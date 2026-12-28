// js/app.js
// UI State, Toy Catalog (matching video categories & mechanics), and Stage Bootstrap

(function () {
  'use strict';

  const TOYS = [
    {
      id: 'jelly_puppies',
      name: '七彩水晶修勾',
      tip: '一颗颗点按捏爆啵啵，再把彩虹果冻揉成一团',
      mode: 'pop_tray',
      radiusScale: 1.20,
      wetness: 0.95,
      categories: ['all', 'burst', 'realistic'],
      tag: { text: '爆浆', cls: 'tag-burst' }
    },
    {
      id: 'puppy_twins',
      name: '修勾双子蛋',
      tip: '按住揉破贴纸保鲜膜，双黄蜜桃流心一起揉超爽',
      mode: 'crispy',
      filmCrispy: true,
      radiusScale: 1.10,
      wetness: 0.88,
      categories: ['all', 'realistic', 'classic'],
      tag: { text: '新款', cls: 'tag-new' }
    },
    {
      id: 'salted_egg',
      name: '流心咸鸭蛋',
      tip: '按住来回揉，两根手指更过瘾',
      mode: 'crispy',
      wetness: 0.85,
      categories: ['all', 'classic', 'realistic'],
      tag: null
    },
    {
      id: 'papagan',
      name: '耙耙柑',
      tip: '捏住皮往外撕，再捏里面那颗',
      mode: 'peel',
      wetness: 0.80,
      categories: ['all', 'peel', 'realistic'],
      tag: { text: '剥皮', cls: 'tag-peel' }
    },
    {
      id: 'cat_paw',
      name: '猫猫爪',
      tip: '按住来回揉，两根手指更过瘾',
      mode: 'crispy',
      wetness: 0.62,
      categories: ['all', 'classic', 'realistic'],
      tag: null
    },
    {
      id: 'galaxy_ball',
      name: '星空球',
      tip: '按住它，一下就爆；爆了接着揉',
      mode: 'burst',
      wetness: 0.92,
      categories: ['all', 'burst'],
      tag: { text: '爆浆', cls: 'tag-burst' }
    },
    {
      id: 'overtime_doll',
      name: '加班小人',
      tip: '按住蓄力把班味捏爆，爆了接着揉',
      mode: 'burst',
      wetness: 0.76,
      categories: ['all', 'burst', 'realistic'],
      tag: { text: '爆浆', cls: 'tag-burst' }
    },
    {
      id: 'strawberry_tart',
      name: '草莓挞',
      tip: '按住来回揉碎酥皮，果酱卡仕达超丝滑',
      mode: 'crispy',
      wetness: 0.78,
      categories: ['all', 'classic', 'realistic'],
      tag: { text: '新款', cls: 'tag-new' }
    }
  ];

  const CATEGORIES = [
    { id: 'all', label: `全部 ${TOYS.length}` },
    { id: 'peel', label: '剥皮款' },
    { id: 'realistic', label: '逼真新款' },
    { id: 'classic', label: '经典脆皮' },
    { id: 'burst', label: '爆浆款' }
  ];

  let activeCategory = 'all';
  let activeToyIndex = 0;
  let stage = null;

  // DOM References
  const glCanvas = document.getElementById('glCanvas');
  const overlayCanvas = document.getElementById('overlayCanvas');
  const elToyName = document.getElementById('currentToyName');
  const elToyTip = document.getElementById('currentToyTip');
  const elCategoryBar = document.getElementById('categoryBar');
  const elCarousel = document.getElementById('toyCarousel');
  const elBtnVibrate = document.getElementById('btnVibrate');
  const elBtnSound = document.getElementById('btnSound');
  const elBtnReset = document.getElementById('btnReset');
  const elBtnNext = document.getElementById('btnNext');
  const elResetThumb = document.getElementById('resetThumb');
  const elNextThumb = document.getElementById('nextThumb');
  const elNextToyName = document.getElementById('nextToyName');
  const elBurstHint = document.getElementById('burstHint');

  function getFilteredToys() {
    if (activeCategory === 'all') return TOYS;
    return TOYS.filter((t) => t.categories.includes(activeCategory));
  }

  function renderCategories() {
    elCategoryBar.innerHTML = '';
    for (const cat of CATEGORIES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cat-pill' + (cat.id === activeCategory ? ' active' : '');
      btn.textContent = cat.label;
      btn.addEventListener('click', () => {
        activeCategory = cat.id;
        renderCategories();
        renderCarousel();
      });
      elCategoryBar.appendChild(btn);
    }
  }

  function renderCarousel() {
    elCarousel.innerHTML = '';
    const list = getFilteredToys();
    const curToy = TOYS[activeToyIndex];

    for (const toy of list) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'toy-card' + (toy.id === curToy.id ? ' active' : '');

      if (toy.tag) {
        const badge = document.createElement('span');
        badge.className = `toy-tag ${toy.tag.cls}`;
        badge.textContent = toy.tag.text;
        card.appendChild(badge);
      }

      const img = document.createElement('img');
      img.className = 'toy-card-thumb';
      img.alt = toy.name;
      img.src = window.SquishyTextures.getToyThumbnailURL(toy.id);
      card.appendChild(img);

      const label = document.createElement('span');
      label.className = 'toy-card-name';
      label.textContent = toy.name;
      card.appendChild(label);

      card.addEventListener('click', () => {
        const idx = TOYS.findIndex((t) => t.id === toy.id);
        if (idx >= 0) selectToy(idx);
      });

      elCarousel.appendChild(card);
    }

    requestAnimationFrame(() => {
      const activeCard = elCarousel.querySelector('.toy-card.active');
      if (activeCard) {
        activeCard.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
      }
    });
  }

  function updateBottomBar() {
    const curToy = TOYS[activeToyIndex];
    const nextToy = TOYS[(activeToyIndex + 1) % TOYS.length];

    elToyName.textContent = curToy.name;
    elToyTip.textContent = curToy.tip;

    elResetThumb.src = window.SquishyTextures.getToyThumbnailURL(curToy.id);
    elNextThumb.src = window.SquishyTextures.getToyThumbnailURL(nextToy.id);
    elNextToyName.textContent = nextToy.name;
  }

  function selectToy(index, silent = false) {
    activeToyIndex = (index + TOYS.length) % TOYS.length;
    const toy = TOYS[activeToyIndex];
    stage.loadToy(toy, silent);
    updateBottomBar();
    renderCarousel();
  }

  async function init() {
    if (window.SquishyTextures.preloadExternalAssets) {
      await window.SquishyTextures.preloadExternalAssets();
    }
    stage = new window.SquishyStage(glCanvas, overlayCanvas);

    // Render initial active toy first for instant interactive startup
    renderCategories();
    selectToy(0, true);

    // Desktop horizontal wheel support on carousel
    elCarousel.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        elCarousel.scrollLeft += e.deltaY;
      }
    }, { passive: false });

    // Warm up remaining high-res 480x480 textures progressively during idle frames for instant switching
    let warmIdx = 0;
    const warmNext = () => {
      if (warmIdx < TOYS.length) {
        window.SquishyTextures.getToyTextures(TOYS[warmIdx].id, stage.texSize);
        warmIdx++;
        setTimeout(warmNext, 45);
      }
    };
    setTimeout(warmNext, 180);

    // Toggles
    elBtnVibrate.addEventListener('click', () => {
      const next = !window.ASMRAudio.vibrateEnabled;
      window.ASMRAudio.vibrateEnabled = next;
      elBtnVibrate.classList.toggle('active', next);
      elBtnVibrate.setAttribute('aria-pressed', String(next));
      elBtnVibrate.textContent = next ? '震动 开' : '震动 关';
      if (next) window.ASMRAudio.vibrate(15);
    });

    elBtnSound.addEventListener('click', () => {
      window.ASMRAudio.init();
      const next = !window.ASMRAudio.soundEnabled;
      window.ASMRAudio.soundEnabled = next;
      elBtnSound.classList.toggle('active', next);
      elBtnSound.setAttribute('aria-pressed', String(next));
      elBtnSound.textContent = next ? '声音 开' : '声音 关';
    });

    // Bottom Actions
    elBtnReset.addEventListener('click', () => {
      stage.loadToy(TOYS[activeToyIndex]);
    });

    elBtnNext.addEventListener('click', () => {
      selectToy(activeToyIndex + 1);
    });

    // Live burst tension hint
    setInterval(() => {
      if (!stage || !stage.currentToy) return;
      const showHint = stage.currentToy.mode === 'burst' && !stage.hasBurst && stage.burstPressure > 0.15;
      elBurstHint.classList.toggle('hidden', !showHint);
    }, 80);

    window.addEventListener('resize', () => {
      stage.resize();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
