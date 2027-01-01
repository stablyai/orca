/**
 * Copyright (c) 2026 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { assert } from 'chai';
import { Emitter } from 'common/Event';
import { IRenderDimensions } from 'browser/renderer/shared/Types';
import { ILinkifier2, ILinkifierEvent } from 'browser/Types';
import { ICoreBrowserService, IThemeService } from 'browser/services/Services';
import { IOptionsService } from 'common/services/Services';
import { Terminal } from '@xterm/xterm';
import { LinkRenderLayer } from './LinkRenderLayer';

type Transform = [number, number, number, number, number, number];

interface IFakeContainer {
  children: IFakeCanvas[];
  appendChild: (node: IFakeCanvas) => void;
}

interface IFakeCanvas {
  width: number;
  height: number;
  classList: { add: (name: string) => void };
  style: Record<string, string>;
  parentElement: IFakeContainer | null;
  getContext: (type: string) => IFakeContext;
  remove: () => void;
  contextInitSize: { width: number; height: number } | null;
  sizeHistory: Array<{ width: number; height: number }>;
}

interface IFakeContext {
  canvas: IFakeCanvas;
  fillStyle: string;
  currentTransform: Transform;
  transforms: Transform[];
  clearRects: Array<{ rect: [number, number, number, number]; transform: Transform }>;
  fillRects: Array<[number, number, number, number]>;
  setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
  clearRect: (x: number, y: number, w: number, h: number) => void;
  fillRect: (x: number, y: number, w: number, h: number) => void;
}

function createFakeCanvas(): { canvas: IFakeCanvas; ctx: IFakeContext } {
  let width = 300;
  let height = 150;
  const sizeHistory: Array<{ width: number; height: number }> = [];
  const ctx: IFakeContext = {
    canvas: undefined as unknown as IFakeCanvas,
    fillStyle: '',
    currentTransform: [1, 0, 0, 1, 0, 0],
    transforms: [],
    clearRects: [],
    fillRects: [],
    setTransform(a, b, c, d, e, f) {
      this.currentTransform = [a, b, c, d, e, f];
      this.transforms.push([a, b, c, d, e, f]);
    },
    clearRect(x, y, w, h) {
      this.clearRects.push({ rect: [x, y, w, h], transform: [...this.currentTransform] });
    },
    fillRect(x, y, w, h) {
      this.fillRects.push([x, y, w, h]);
    }
  };
  const canvas: IFakeCanvas = {
    get width() {
      return width;
    },
    set width(value: number) {
      width = value;
      ctx.currentTransform = [1, 0, 0, 1, 0, 0];
      sizeHistory.push({ width, height });
    },
    get height() {
      return height;
    },
    set height(value: number) {
      height = value;
      ctx.currentTransform = [1, 0, 0, 1, 0, 0];
      sizeHistory.push({ width, height });
    },
    classList: { add: () => {} },
    style: {},
    parentElement: null,
    contextInitSize: null,
    getContext() {
      canvas.contextInitSize = { width, height };
      return ctx;
    },
    remove() {
      if (this.parentElement) {
        const idx = this.parentElement.children.indexOf(this);
        if (idx !== -1) {
          this.parentElement.children.splice(idx, 1);
        }
        this.parentElement = null;
      }
    },
    sizeHistory
  };
  ctx.canvas = canvas;
  return { canvas, ctx };
}

function createOddRetinaDimensions(): IRenderDimensions {
  return {
    css: {
      canvas: { width: 1403, height: 1185 },
      cell: { width: 8.5, height: 17 }
    },
    device: {
      canvas: { width: 2805, height: 2370 },
      cell: { width: 17, height: 34 },
      char: { width: 17, height: 34, left: 0, top: 0 }
    }
  };
}

function createHarness() {
  const { canvas, ctx } = createFakeCanvas();
  const onShow = new Emitter<ILinkifierEvent>();
  const onHide = new Emitter<ILinkifierEvent>();
  const onChangeColors = new Emitter<unknown>();
  const container: IFakeContainer = {
    children: [],
    appendChild(node: IFakeCanvas) {
      node.remove();
      this.children.push(node);
      node.parentElement = this;
    }
  };
  const terminal = {} as Terminal;
  const linkifier = {
    onShowLinkUnderline: onShow.event,
    onHideLinkUnderline: onHide.event
  } as unknown as ILinkifier2;
  const coreBrowserService = {
    dpr: 2,
    mainDocument: { createElement: () => canvas }
  } as unknown as ICoreBrowserService;
  const optionsService = {} as IOptionsService;
  const themeService = {
    colors: {
      foreground: { css: '#ffffff' },
      background: { css: '#000000' },
      ansi: new Array(256).fill({ css: '#00ff00' })
    },
    onChangeColors: onChangeColors.event
  } as unknown as IThemeService;

  const layer = new LinkRenderLayer(
    container as unknown as HTMLElement,
    2,
    terminal,
    linkifier,
    coreBrowserService,
    optionsService,
    themeService
  );
  return { layer, canvas, ctx, container, terminal, onShow, onHide };
}

describe('LinkRenderLayer', () => {
  it('initializes at 0x0 before context creation and stays detached when idle on odd-width Retina dimensions', () => {
    const { layer, canvas, container, terminal } = createHarness();

    assert.deepStrictEqual(canvas.contextInitSize, { width: 0, height: 0 });
    assert.strictEqual(canvas.width, 0);
    assert.strictEqual(canvas.height, 0);
    assert.strictEqual(canvas.parentElement, null);
    assert.deepStrictEqual(container.children, []);

    layer.resize(terminal, createOddRetinaDimensions());

    assert.strictEqual(canvas.width, 0);
    assert.strictEqual(canvas.height, 0);
    assert.strictEqual(canvas.parentElement, null);
    assert.strictEqual(canvas.style.width, '0px');
    assert.strictEqual(canvas.style.top, '0px');
    assert.strictEqual(canvas.style.height, '0px');
    assert.isFalse(
      canvas.sizeHistory.some((s) => s.width === 2805 && s.height === 2370),
      'resize must never allocate a full-screen 2805x2370 backing store'
    );
  });

  it('allocates and attaches only the hovered row strip on odd-width Retina dimensions', () => {
    const { layer, canvas, ctx, container, terminal, onShow } = createHarness();
    layer.resize(terminal, createOddRetinaDimensions());

    onShow.fire({ x1: 4, y1: 10, x2: 20, y2: 10, cols: 165, fg: undefined });

    assert.strictEqual(canvas.parentElement, container);
    assert.strictEqual(canvas.width, 2805);
    assert.strictEqual(canvas.height, 34);
    assert.strictEqual(canvas.style.width, '1403px');
    assert.strictEqual(canvas.style.top, '170px');
    assert.strictEqual(canvas.style.height, '17px');
    assert.deepStrictEqual(ctx.transforms.at(-1), [1, 0, 0, 1, 0, -340]);
    assert.deepStrictEqual(ctx.fillRects, [[68, 371, 272, 2]]);
  });

  it('resets transform to identity before clearing when moving directly between same-height links', () => {
    const { layer, canvas, ctx, terminal, onShow } = createHarness();
    layer.resize(terminal, createOddRetinaDimensions());

    onShow.fire({ x1: 4, y1: 10, x2: 20, y2: 10, cols: 165, fg: undefined });
    ctx.clearRects.length = 0;
    ctx.fillRects.length = 0;

    onShow.fire({ x1: 2, y1: 20, x2: 12, y2: 20, cols: 165, fg: undefined });

    assert.strictEqual(canvas.width, 2805);
    assert.strictEqual(canvas.height, 34);
    assert.strictEqual(canvas.style.top, '340px');
    assert.strictEqual(canvas.style.height, '17px');
    assert.deepStrictEqual(ctx.clearRects, [
      { rect: [0, 0, 2805, 34], transform: [1, 0, 0, 1, 0, 0] }
    ]);
    assert.deepStrictEqual(ctx.transforms.at(-1), [1, 0, 0, 1, 0, -680]);
    assert.deepStrictEqual(ctx.fillRects, [[34, 711, 170, 2]]);
  });

  it('spans wrapped multi-line and sibling links without allocating the full viewport', () => {
    const { layer, canvas, ctx, terminal, onShow } = createHarness();
    layer.resize(terminal, createOddRetinaDimensions());

    onShow.fire({
      x1: 10,
      y1: 5,
      x2: 8,
      y2: 7,
      cols: 165,
      fg: undefined,
      siblings: [{ y: 3, x1: 1, x2: 6 }]
    });

    assert.strictEqual(canvas.width, 2805);
    assert.strictEqual(canvas.height, 170);
    assert.strictEqual(canvas.style.top, '51px');
    assert.strictEqual(canvas.style.height, '85px');
    assert.deepStrictEqual(ctx.transforms.at(-1), [1, 0, 0, 1, 0, -102]);
    assert.deepStrictEqual(ctx.fillRects, [
      [170, 201, 2635, 2],
      [0, 235, 2805, 2],
      [0, 269, 136, 2],
      [17, 133, 85, 2]
    ]);
  });

  it('clamps partially out-of-bounds rows and skips drawing on fully out-of-bounds or invalid dimensions', () => {
    const { layer, canvas, ctx, container, terminal, onShow } = createHarness();

    // Before first resize: must not allocate or draw.
    onShow.fire({ x1: 0, y1: 0, x2: 5, y2: 0, cols: 165, fg: undefined });
    assert.strictEqual(canvas.width, 0);
    assert.strictEqual(canvas.parentElement, null);
    assert.deepStrictEqual(ctx.fillRects, []);

    // Non-positive width with positive height: must not allocate or attach a 0xH canvas.
    layer.resize(terminal, {
      css: { canvas: { width: 0, height: 1185 }, cell: { width: 0, height: 17 } },
      device: { canvas: { width: 0, height: 2370 }, cell: { width: 0, height: 34 }, char: { width: 0, height: 34, left: 0, top: 0 } }
    });
    onShow.fire({ x1: 0, y1: 0, x2: 5, y2: 0, cols: 165, fg: undefined });
    assert.strictEqual(canvas.width, 0);
    assert.strictEqual(canvas.parentElement, null);
    assert.deepStrictEqual(ctx.fillRects, []);

    // Partially clipped at top (y1 = -1, y2 = 0) clamps to row 0 only (height = 34).
    layer.resize(terminal, createOddRetinaDimensions());
    onShow.fire({ x1: 0, y1: -1, x2: 5, y2: 0, cols: 165, fg: undefined });
    assert.strictEqual(canvas.parentElement, container);
    assert.strictEqual(canvas.height, 34);
    assert.strictEqual(canvas.style.top, '0px');
    assert.strictEqual(canvas.style.height, '17px');

    // Fully past bottom (y = 100 -> top >= 2370): releases prior backing, detaches, and skips fillRect.
    ctx.fillRects.length = 0;
    onShow.fire({ x1: 0, y1: 100, x2: 5, y2: 100, cols: 165, fg: undefined });
    assert.strictEqual(canvas.width, 0);
    assert.strictEqual(canvas.height, 0);
    assert.strictEqual(canvas.parentElement, null);
    assert.deepStrictEqual(ctx.fillRects, []);
  });

  it('releases backing to 0x0 and detaches on hide, reset, active resize, and dispose', () => {
    const { layer, canvas, container, terminal, onShow, onHide } = createHarness();
    layer.resize(terminal, createOddRetinaDimensions());

    const assertReleased = () => {
      assert.strictEqual(canvas.width, 0);
      assert.strictEqual(canvas.height, 0);
      assert.strictEqual(canvas.parentElement, null);
      assert.strictEqual(canvas.style.width, '0px');
      assert.strictEqual(canvas.style.top, '0px');
      assert.strictEqual(canvas.style.height, '0px');
      assert.deepStrictEqual(container.children, []);
    };

    onShow.fire({ x1: 0, y1: 1, x2: 5, y2: 1, cols: 165, fg: undefined });
    assert.strictEqual(canvas.height, 34);
    assert.strictEqual(canvas.parentElement, container);
    onHide.fire({ x1: 0, y1: 1, x2: 5, y2: 1, cols: 165, fg: undefined });
    assertReleased();

    onShow.fire({ x1: 0, y1: 1, x2: 5, y2: 1, cols: 165, fg: undefined });
    assert.strictEqual(canvas.height, 34);
    layer.reset(terminal);
    assertReleased();

    onShow.fire({ x1: 0, y1: 1, x2: 5, y2: 1, cols: 165, fg: undefined });
    assert.strictEqual(canvas.height, 34);
    layer.resize(terminal, createOddRetinaDimensions());
    assertReleased();

    onShow.fire({ x1: 0, y1: 1, x2: 5, y2: 1, cols: 165, fg: undefined });
    assert.strictEqual(canvas.height, 34);
    layer.dispose();
    assert.strictEqual(canvas.width, 0);
    assert.strictEqual(canvas.height, 0);
    assert.strictEqual(canvas.parentElement, null);
  });
});
