/**
 * Copyright (c) 2026 The xterm.js authors. All rights reserved.
 * @license MIT
 */
import { assert } from 'chai';
import { NULL_CELL_CODE } from 'common/buffer/Constants';
import { GlyphRenderer } from './GlyphRenderer';
import type { IRenderModel, IRasterizedGlyph, ITextureAtlas, ITextureAtlasPage, IWebGL2RenderingContext } from './Types';
import type { Terminal } from '@xterm/xterm';
import type { IRenderDimensions } from 'browser/renderer/shared/Types';
import type { ILogService, IOptionsService } from 'common/services/Services';
import type { GLTexture } from './WebglUtils';

interface ITexImageCall {
  slot: number;
  isShrink: boolean;
  width?: number;
  height?: number;
}

interface ITexSubImageCall {
  slot: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface IFakeGlHarness {
  gl: IWebGL2RenderingContext;
  texImageCalls: ITexImageCall[];
  texSubImageCalls: ITexSubImageCall[];
  boundTextures: Array<WebGLTexture | null>;
  clearCalls: () => void;
}

function createFakeGl(): IFakeGlHarness {
  const TEXTURE0 = 0x84c0;
  let activeSlot = 0;
  const texImageCalls: ITexImageCall[] = [];
  const texSubImageCalls: ITexSubImageCall[] = [];
  const boundTextures: Array<WebGLTexture | null> = [];
  const gl = {
    MAX_TEXTURE_IMAGE_UNITS: 0x8872,
    MAX_TEXTURE_SIZE: 0x0d33,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    STREAM_DRAW: 0x88e0,
    FLOAT: 0x1406,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    CLAMP_TO_EDGE: 0x812f,
    LINEAR: 0x2601,
    RGBA: 0x1908,
    BLEND: 0x0be2,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    TRIANGLE_STRIP: 0x0005,
    UNPACK_SKIP_PIXELS: 0x0cf4,
    UNPACK_SKIP_ROWS: 0x0cf3,
    getParameter: (pname: number) => (pname === 0x8872 ? 8 : 4096),
    createProgram: () => ({}),
    deleteProgram: () => {},
    createShader: () => ({}),
    deleteShader: () => {},
    shaderSource: () => {},
    compileShader: () => {},
    attachShader: () => {},
    linkProgram: () => {},
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getUniformLocation: () => ({}),
    createVertexArray: () => ({}),
    deleteVertexArray: () => {},
    bindVertexArray: () => {},
    createBuffer: () => ({}),
    deleteBuffer: () => {},
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribDivisor: () => {},
    useProgram: () => {},
    uniform1iv: () => {},
    uniformMatrix4fv: () => {},
    uniform2f: () => {},
    createTexture: () => ({}),
    deleteTexture: () => {},
    activeTexture: (unit: number) => {
      activeSlot = unit - TEXTURE0;
    },
    bindTexture: (_target: number, texture: WebGLTexture | null) => {
      boundTextures[activeSlot] = texture;
    },
    texParameteri: () => {},
    texImage2D: (...args: unknown[]) => {
      if (args.length >= 9 && typeof args[3] === 'number' && typeof args[4] === 'number') {
        texImageCalls.push({ slot: activeSlot, isShrink: true, width: args[3], height: args[4] });
      } else {
        texImageCalls.push({ slot: activeSlot, isShrink: false });
      }
    },
    texSubImage2D: (...args: unknown[]) => {
      texSubImageCalls.push({
        slot: activeSlot,
        x: typeof args[2] === 'number' ? args[2] : -1,
        y: typeof args[3] === 'number' ? args[3] : -1,
        width: typeof args[4] === 'number' ? args[4] : -1,
        height: typeof args[5] === 'number' ? args[5] : -1
      });
    },
    pixelStorei: () => {},
    enable: () => {},
    blendFunc: () => {},
    viewport: () => {},
    drawElementsInstanced: () => {}
  };
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: GlyphRenderer only invokes the WebGL2 members stubbed above.
    gl: gl as unknown as IWebGL2RenderingContext,
    texImageCalls,
    texSubImageCalls,
    boundTextures,
    clearCalls: () => {
      texImageCalls.length = 0;
      texSubImageCalls.length = 0;
    }
  };
}

function createFakePage(
  version: number,
  generation = version,
  glyphs: ReadonlyArray<IRasterizedGlyph> = []
): { page: ITextureAtlasPage; setVersion: (next: number) => void } {
  let currentVersion = version;
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: GlyphRenderer only reads canvas dimensions and passes canvas to stubbed texImage2D.
  const canvas = { width: 512, height: 512 } as unknown as HTMLCanvasElement;
  return {
    page: {
      canvas,
      get version() {
        return currentVersion;
      },
      generation,
      glyphs
    },
    setVersion: (next: number) => {
      currentVersion = next;
    }
  };
}

function createGlyph(texturePage: number, x = 0, y = 0): IRasterizedGlyph {
  return {
    offset: { x: 0, y: 0 },
    texturePage,
    texturePosition: { x, y },
    texturePositionClipSpace: { x: x / 512, y: y / 512 },
    size: { x: 8, y: 16 },
    sizeClipSpace: { x: 8 / 512, y: 16 / 512 }
  };
}

function createFakeAtlas(pages: ITextureAtlasPage[], glyphByCode: Map<number, IRasterizedGlyph>): {
  atlas: ITextureAtlas;
  setPages: (next: ITextureAtlasPage[]) => void;
  bumpLayoutVersion: () => void;
} {
  let currentPages = pages;
  let layoutVersion = 1;
  const noopEvent = () => ({ dispose: () => {} });
  const atlas: ITextureAtlas = {
    get pages() {
      return currentPages;
    },
    get pageLayoutVersion() {
      return layoutVersion;
    },
    onAddTextureAtlasCanvas: noopEvent,
    onRemoveTextureAtlasCanvas: noopEvent,
    warmUp: () => {},
    beginFrame: () => {},
    clearTexture: () => {},
    dispose: () => {},
    getRasterizedGlyph: (code: number) => {
      const glyph = glyphByCode.get(code);
      if (!glyph) {
        throw new Error(`Missing fake glyph for code ${code}`);
      }
      return glyph;
    },
    getRasterizedGlyphCombinedChar: () => {
      throw new Error('Unexpected combined char lookup');
    }
  };
  return {
    atlas,
    setPages: (next: ITextureAtlasPage[]) => {
      currentPages = next;
    },
    bumpLayoutVersion: () => {
      layoutVersion++;
    }
  };
}

function createRenderModel(lineLengths: number[]): IRenderModel {
  return {
    cells: new Uint32Array(0),
    lineLengths: new Uint32Array(lineLengths),
    selection: {
      hasSelection: false,
      columnSelectMode: false,
      viewportStartRow: 0,
      viewportEndRow: 0,
      viewportCappedStartRow: 0,
      viewportCappedEndRow: 0,
      startCol: 0,
      endCol: 0,
      selectionModel: { selectionStart: undefined, selectionEnd: undefined }
    }
  };
}

interface IGlyphRendererInternals {
  _atlasTextures: GLTexture[];
  _uploadedTextureCount: number;
}

function getInternals(renderer: GlyphRenderer): IGlyphRendererInternals {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests inspect the same internal fields read by terminal-webgl-atlas-shrink.ts.
  return renderer as unknown as IGlyphRendererInternals;
}

function createRenderer(rows: number, cols: number, cellWidth = 8): { renderer: GlyphRenderer; harness: IFakeGlHarness } {
  const harness = createFakeGl();
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: GlyphRenderer only reads rows, cols, and element on the terminal.
  const terminal = { rows, cols, element: undefined } as unknown as Terminal;
  const dimensions: IRenderDimensions = {
    css: { canvas: { width: 80, height: 64 }, cell: { width: cellWidth, height: 16 } },
    device: {
      canvas: { width: 80, height: 64 },
      cell: { width: cellWidth, height: 16 },
      char: { width: 8, height: 16, left: 0, top: 0 }
    }
  };
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: GlyphRenderer only reads rawOptions.rescaleOverlappingGlyphs.
  const optionsService = { rawOptions: { rescaleOverlappingGlyphs: false } } as unknown as IOptionsService;
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test scenarios do not trigger warnings or shader errors.
  const logService = { error: () => {}, warn: () => {} } as unknown as ILogService;
  const renderer = new GlyphRenderer(terminal, harness.gl, dimensions, optionsService, logService);
  harness.clearCalls();
  return { renderer, harness };
}

describe('GlyphRenderer on-demand atlas page upload', () => {
  it('uploads_only_referenced_atlas_pages_for_viewport', () => {
    const { renderer, harness } = createRenderer(2, 2);
    const pages = [createFakePage(1), createFakePage(2), createFakePage(3), createFakePage(4)];
    const glyphs = new Map([
      [65, createGlyph(0)],
      [66, createGlyph(2)]
    ]);
    const { atlas } = createFakeAtlas(pages.map((entry) => entry.page), glyphs);

    renderer.setAtlas(atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    renderer.updateCell(0, 1, 66, 0, 0, 0, 'B', 1, 0);
    renderer.render(createRenderModel([1, 1]));

    const uploadedSlots = harness.texImageCalls.filter((call) => !call.isShrink).map((call) => call.slot);
    assert.deepEqual(uploadedSlots, [0, 2]);
    assert.equal(getInternals(renderer)._uploadedTextureCount, 3);
  });

  it('reuploads_only_referenced_pages_after_hidden_atlas_shrink', () => {
    const { renderer, harness } = createRenderer(2, 2);
    const pages = [createFakePage(1), createFakePage(2), createFakePage(3), createFakePage(4)];
    const glyphs = new Map([
      [65, createGlyph(0)],
      [66, createGlyph(2)]
    ]);
    const { atlas } = createFakeAtlas(pages.map((entry) => entry.page), glyphs);

    renderer.setAtlas(atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    renderer.updateCell(0, 1, 66, 0, 0, 0, 'B', 1, 0);
    renderer.render(createRenderModel([1, 1]));

    // Simulate shrinkHiddenWebglAtlasTextures resetting slots below the high-water mark to 1x1 / version -1.
    const internals = getInternals(renderer);
    for (let i = 0; i < internals._uploadedTextureCount; i++) {
      internals._atlasTextures[i].version = -1;
    }
    internals._uploadedTextureCount = 0;
    harness.clearCalls();

    renderer.render(createRenderModel([1, 1]));

    const uploadedSlots = harness.texImageCalls.filter((call) => !call.isShrink).map((call) => call.slot);
    assert.deepEqual(uploadedSlots, [0, 2]);
    assert.equal(internals._uploadedTextureCount, 3);
  });

  it('releases_removed_slots_when_atlas_merges_and_shrinks', () => {
    const { renderer, harness } = createRenderer(2, 2);
    const glyphD = createGlyph(3);
    const pages = [createFakePage(1), createFakePage(2), createFakePage(3), createFakePage(4, 4, [glyphD])];
    const glyphs = new Map([[68, glyphD]]);
    const fakeAtlas = createFakeAtlas(pages.map((entry) => entry.page), glyphs);

    renderer.setAtlas(fakeAtlas.atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 68, 0, 0, 0, 'D', 1, 0);
    renderer.render(createRenderModel([1, 0]));
    const internals = getInternals(renderer);
    assert.equal(internals._uploadedTextureCount, 4);
    assert.equal(internals._atlasTextures[3].uploadedGlyphs, 1);

    // Merge all 4 pages down to a single page and rebuild vertices before rendering.
    fakeAtlas.setPages([createFakePage(5).page]);
    fakeAtlas.bumpLayoutVersion();
    glyphs.set(68, createGlyph(0));
    harness.clearCalls();

    assert.isTrue(renderer.beginFrame());
    renderer.clear();
    renderer.updateCell(0, 0, 68, 0, 0, 0, 'D', 1, 0);
    renderer.render(createRenderModel([1, 0]));

    const shrunkCalls = harness.texImageCalls.filter((call) => call.isShrink);
    assert.deepEqual(shrunkCalls, [
      { slot: 1, isShrink: true, width: 1, height: 1 },
      { slot: 2, isShrink: true, width: 1, height: 1 },
      { slot: 3, isShrink: true, width: 1, height: 1 }
    ]);
    assert.equal(internals._atlasTextures[1].version, -1);
    assert.equal(internals._atlasTextures[2].version, -1);
    assert.equal(internals._atlasTextures[3].version, -1);
    assert.equal(internals._atlasTextures[3].pageGeneration, -1);
    assert.equal(internals._atlasTextures[3].uploadedGlyphs, 0);
    assert.equal(internals._uploadedTextureCount, 1);
  });

  it('empty_rows_and_cleared_cells_do_not_trigger_unused_page_uploads', () => {
    const { renderer, harness } = createRenderer(4, 2);
    const pages = [createFakePage(1), createFakePage(2), createFakePage(3)];
    const glyphs = new Map<number, IRasterizedGlyph>([
      [65, createGlyph(0)],
      [67, createGlyph(2)],
      [
        32,
        {
          offset: { x: 0, y: 0 },
          texturePage: 2,
          texturePosition: { x: 0, y: 0 },
          texturePositionClipSpace: { x: 0, y: 0 },
          size: { x: 0, y: 0 },
          sizeClipSpace: { x: 0, y: 0 }
        }
      ]
    ]);
    const { atlas } = createFakeAtlas(pages.map((entry) => entry.page), glyphs);

    renderer.setAtlas(atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    renderer.updateCell(0, 1, 67, 0, 0, 0, 'C', 1, 0);
    renderer.updateCell(0, 2, 67, 0, 0, 0, 'C', 1, 0);
    renderer.updateCell(0, 3, 67, 0, 0, 0, 'C', 1, 0);
    renderer.render(createRenderModel([1, 1, 1, 1]));

    harness.clearCalls();
    renderer.updateCell(0, 1, 65, 0, 0, 0, 'A', 1, 0);
    renderer.updateCell(0, 2, 32, 0, 0, 0, ' ', 1, 0);
    renderer.updateCell(0, 3, NULL_CELL_CODE, 0, 0, 0, '', 0, 0);
    renderer.markRowsDirty(1, 3);
    pages[2].setVersion(10);
    renderer.render(createRenderModel([1, 1, 1, 0]));

    const uploadedSlots = harness.texImageCalls.filter((call) => !call.isShrink).map((call) => call.slot);
    assert.deepEqual(uploadedSlots, []);
  });

  it('releases_unreferenced_replaced_page_slot_without_uploading_or_repeating', () => {
    const { renderer, harness } = createRenderer(2, 2);
    const glyphD = createGlyph(3);
    const initialPages = [createFakePage(1, 1), createFakePage(2, 2), createFakePage(3, 3), createFakePage(4, 4, [glyphD])];
    const glyphs = new Map([
      [65, createGlyph(0)],
      [68, glyphD]
    ]);
    const fakeAtlas = createFakeAtlas(initialPages.map((entry) => entry.page), glyphs);

    renderer.setAtlas(fakeAtlas.atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    renderer.updateCell(0, 1, 68, 0, 0, 0, 'D', 1, 0);
    renderer.render(createRenderModel([1, 1]));
    const internals = getInternals(renderer);
    assert.equal(internals._uploadedTextureCount, 4);
    assert.equal(internals._atlasTextures[3].uploadedGlyphs, 1);

    // Replace slot 3 with a new page generation while dropping references to it.
    const replacedSlot3 = createFakePage(5, 5);
    fakeAtlas.setPages([initialPages[0].page, initialPages[1].page, initialPages[2].page, replacedSlot3.page]);
    harness.clearCalls();
    renderer.updateCell(0, 1, 65, 0, 0, 0, 'A', 1, 0);
    renderer.markRowsDirty(1, 1);
    renderer.render(createRenderModel([1, 1]));

    assert.deepEqual(harness.texImageCalls, [{ slot: 3, isShrink: true, width: 1, height: 1 }]);
    assert.equal(internals._atlasTextures[3].version, -1);
    assert.equal(internals._atlasTextures[3].pageGeneration, -1);
    assert.equal(internals._atlasTextures[3].uploadedGlyphs, 0);

    // Repeating render with the slot still unreferenced must not shrink it again.
    harness.clearCalls();
    renderer.render(createRenderModel([1, 1]));
    assert.deepEqual(harness.texImageCalls, []);

    // Referencing slot 3 later must upload the replacement page in full.
    renderer.updateCell(0, 1, 68, 0, 0, 0, 'D', 1, 0);
    renderer.markRowsDirty(1, 1);
    renderer.render(createRenderModel([1, 1]));
    assert.deepEqual(harness.texImageCalls, [{ slot: 3, isShrink: false }]);
    assert.equal(internals._atlasTextures[3].version, 5);
    assert.equal(internals._atlasTextures[3].pageGeneration, 5);
  });

  it('keeps_unreferenced_surviving_page_when_generation_matches_and_version_bumps', () => {
    const { renderer, harness } = createRenderer(2, 2);
    const pages = [createFakePage(1, 1), createFakePage(2, 2)];
    const glyphs = new Map([
      [65, createGlyph(0)],
      [66, createGlyph(1)]
    ]);
    const fakeAtlas = createFakeAtlas(pages.map((entry) => entry.page), glyphs);

    renderer.setAtlas(fakeAtlas.atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    renderer.updateCell(0, 1, 66, 0, 0, 0, 'B', 1, 0);
    renderer.render(createRenderModel([1, 1]));

    harness.clearCalls();
    renderer.updateCell(0, 1, 65, 0, 0, 0, 'A', 1, 0);
    renderer.markRowsDirty(1, 1);
    pages[1].setVersion(9);
    renderer.render(createRenderModel([1, 1]));

    assert.deepEqual(harness.texImageCalls, []);
    const internals = getInternals(renderer);
    assert.equal(internals._atlasTextures[1].version, 2);
    assert.equal(internals._atlasTextures[1].pageGeneration, 2);
  });

  it('does_not_reshrink_unreferenced_slot_after_hidden_atlas_shrink', () => {
    const { renderer, harness } = createRenderer(2, 2);
    const pages = [createFakePage(1, 1), createFakePage(2, 2)];
    const glyphs = new Map([
      [65, createGlyph(0)],
      [66, createGlyph(1)]
    ]);
    const fakeAtlas = createFakeAtlas(pages.map((entry) => entry.page), glyphs);

    renderer.setAtlas(fakeAtlas.atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    renderer.updateCell(0, 1, 66, 0, 0, 0, 'B', 1, 0);
    renderer.render(createRenderModel([1, 1]));

    // Simulate shrinkHiddenWebglAtlasTextures resetting version and uploaded count while leaving pageGeneration.
    const internals = getInternals(renderer);
    for (let i = 0; i < internals._uploadedTextureCount; i++) {
      internals._atlasTextures[i].version = -1;
    }
    internals._uploadedTextureCount = 0;
    fakeAtlas.setPages([pages[0].page, createFakePage(3, 3).page]);
    harness.clearCalls();
    renderer.updateCell(0, 1, 65, 0, 0, 0, 'A', 1, 0);
    renderer.markRowsDirty(1, 1);
    renderer.render(createRenderModel([1, 1]));

    assert.deepEqual(harness.texImageCalls, [{ slot: 0, isShrink: false }]);
  });

  it('releases_unreferenced_slot_after_set_atlas_swap_with_new_generation', () => {
    const { renderer, harness } = createRenderer(2, 2);
    const glyphs = new Map([
      [65, createGlyph(0)],
      [66, createGlyph(1)]
    ]);
    const atlas1 = createFakeAtlas([createFakePage(1, 1).page, createFakePage(2, 2).page], glyphs);
    const atlas2 = createFakeAtlas([createFakePage(10, 10).page, createFakePage(11, 11).page], glyphs);

    renderer.setAtlas(atlas1.atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    renderer.updateCell(0, 1, 66, 0, 0, 0, 'B', 1, 0);
    renderer.render(createRenderModel([1, 1]));

    harness.clearCalls();
    renderer.setAtlas(atlas2.atlas);
    renderer.updateCell(0, 1, 65, 0, 0, 0, 'A', 1, 0);
    renderer.markRowsDirty(1, 1);
    renderer.render(createRenderModel([1, 1]));

    assert.deepEqual(harness.texImageCalls, [
      { slot: 0, isShrink: false },
      { slot: 1, isShrink: true, width: 1, height: 1 }
    ]);
    const internals = getInternals(renderer);
    assert.equal(internals._atlasTextures[1].version, -1);
    assert.equal(internals._atlasTextures[1].pageGeneration, -1);
  });

  it('ignores_zero_height_clipped_space_from_negative_letter_spacing', () => {
    // cell.width (6) < char.width (8) makes $leftCellPadding = -1, producing non-zero a_size.x with a_size.y === 0.
    const { renderer, harness } = createRenderer(1, 2, 6);
    const pages = [createFakePage(1, 1)];
    const glyphs = new Map<number, IRasterizedGlyph>([
      [
        32,
        {
          offset: { x: 0, y: 0 },
          texturePage: 0,
          texturePosition: { x: 0, y: 0 },
          texturePositionClipSpace: { x: 0, y: 0 },
          size: { x: 0, y: 0 },
          sizeClipSpace: { x: 0, y: 0 }
        }
      ]
    ]);
    const { atlas } = createFakeAtlas(pages.map((entry) => entry.page), glyphs);

    renderer.setAtlas(atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 32, 1, 0, 0, ' ', 1, 0);
    renderer.render(createRenderModel([1]));

    assert.deepEqual(harness.texImageCalls, []);
  });

  it('ignores_zero_width_clipped_glyph_with_nonzero_height', () => {
    // offset.x === size.x === 8 with $leftCellPadding = 0 clips a_size.x to 0 while keeping a_size.y > 0.
    const { renderer, harness } = createRenderer(1, 2, 8);
    const pages = [createFakePage(1, 1), createFakePage(2, 2), createFakePage(3, 3)];
    const glyphs = new Map<number, IRasterizedGlyph>([
      [
        66,
        {
          offset: { x: 8, y: 0 },
          texturePage: 2,
          texturePosition: { x: 0, y: 0 },
          texturePositionClipSpace: { x: 0, y: 0 },
          size: { x: 8, y: 16 },
          sizeClipSpace: { x: 8 / 512, y: 16 / 512 }
        }
      ]
    ]);
    const { atlas } = createFakeAtlas(pages.map((entry) => entry.page), glyphs);

    renderer.setAtlas(atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 66, 1, 0, 0, 'B', 1, 0);
    renderer.render(createRenderModel([1]));

    assert.deepEqual(harness.texImageCalls, []);
  });

  it('uploads_all_pages_referenced_within_a_single_row', () => {
    const { renderer, harness } = createRenderer(1, 2);
    const pages = [createFakePage(1), createFakePage(2), createFakePage(3), createFakePage(4)];
    const glyphs = new Map([
      [65, createGlyph(0)],
      [67, createGlyph(2)]
    ]);
    const { atlas } = createFakeAtlas(pages.map((entry) => entry.page), glyphs);

    renderer.setAtlas(atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    renderer.updateCell(1, 0, 67, 0, 0, 0, 'C', 1, 0);
    renderer.render(createRenderModel([2]));

    const uploadedSlots = harness.texImageCalls.filter((call) => !call.isShrink).map((call) => call.slot);
    assert.deepEqual(uploadedSlots, [0, 2]);
    assert.equal(getInternals(renderer)._uploadedTextureCount, 3);
  });

  it('skips_stale_row_bitmask_when_line_length_is_zero', () => {
    const { renderer, harness } = createRenderer(2, 2);
    const pages = [createFakePage(1, 1), createFakePage(2, 2), createFakePage(3, 3)];
    const glyphs = new Map([
      [65, createGlyph(0)],
      [67, createGlyph(2)]
    ]);
    const { atlas } = createFakeAtlas(pages.map((entry) => entry.page), glyphs);

    renderer.setAtlas(atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    renderer.updateCell(0, 1, 67, 0, 0, 0, 'C', 1, 0);
    renderer.render(createRenderModel([1, 1]));

    // Omit markRowsDirty so _rowUsedPages[1] stays stale while lineLengths[1] becomes 0.
    harness.clearCalls();
    pages[2].setVersion(10);
    renderer.render(createRenderModel([1, 0]));

    assert.deepEqual(harness.texImageCalls, []);
  });

  it('ignores_out_of_range_atlas_page_indices', () => {
    const { renderer, harness } = createRenderer(1, 2);
    const pages = [createFakePage(1, 1), createFakePage(2, 2)];
    const glyphs = new Map([[65, createGlyph(32)]]);
    const { atlas } = createFakeAtlas(pages.map((entry) => entry.page), glyphs);

    renderer.setAtlas(atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    renderer.render(createRenderModel([1]));

    assert.deepEqual(harness.texImageCalls, []);
  });

  it('rebinds_moved_unreferenced_page_by_generation_for_incremental_upload', () => {
    const { renderer, harness } = createRenderer(2, 2);
    const glyphC = createGlyph(2, 0, 0);
    const page2Glyphs = [glyphC];
    const page0 = createFakePage(1, 1);
    const page1 = createFakePage(2, 2);
    const page2 = createFakePage(5, 5, page2Glyphs);
    const glyphs = new Map([
      [65, createGlyph(0)],
      [66, createGlyph(1)],
      [67, glyphC]
    ]);
    const fakeAtlas = createFakeAtlas([page0.page, page1.page, page2.page], glyphs);

    renderer.setAtlas(fakeAtlas.atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    // Keep slot 1 live with a different generation so rebinding must skip it to reach slot 2.
    renderer.updateCell(1, 0, 66, 0, 0, 0, 'B', 1, 0);
    renderer.updateCell(0, 1, 67, 0, 0, 0, 'C', 1, 0);
    renderer.render(createRenderModel([2, 1]));

    const internals = getInternals(renderer);
    const page1Handle = internals._atlasTextures[1].texture;
    const page2Handle = internals._atlasTextures[2].texture;
    assert.equal(internals._atlasTextures[1].version, 2);
    assert.equal(internals._atlasTextures[1].pageGeneration, 2);

    // Unreference page 2, then append a glyph (bumping version within the same generation).
    harness.clearCalls();
    renderer.updateCell(0, 1, 65, 0, 0, 0, 'A', 1, 0);
    renderer.markRowsDirty(1, 1);
    const glyphD = createGlyph(0, 8, 0);
    page2Glyphs.push(glyphD);
    page2.setVersion(9);
    renderer.render(createRenderModel([2, 1]));
    assert.deepEqual(harness.texImageCalls, []);
    assert.equal(internals._atlasTextures[2].version, 5);
    assert.equal(internals._atlasTextures[2].pageGeneration, 5);

    // Merge removes earlier pages, moving page 2 to slot 0, which becomes referenced again.
    harness.clearCalls();
    fakeAtlas.setPages([page2.page]);
    fakeAtlas.bumpLayoutVersion();
    glyphs.set(68, glyphD);

    assert.isTrue(renderer.beginFrame());
    renderer.clear();
    renderer.updateCell(0, 0, 68, 0, 0, 0, 'D', 1, 0);
    renderer.render(createRenderModel([1, 0]));

    assert.equal(internals._atlasTextures[0].texture, page2Handle);
    assert.equal(internals._atlasTextures[1].texture, page1Handle);
    assert.equal(harness.boundTextures[0], page2Handle);
    assert.deepEqual(harness.texImageCalls.filter((call) => !call.isShrink), []);
    assert.deepEqual(harness.texSubImageCalls, [{ slot: 0, x: 8, y: 0, width: 8, height: 16 }]);
    assert.equal(internals._atlasTextures[0].version, 9);
    assert.equal(internals._atlasTextures[0].pageGeneration, 5);
    assert.equal(internals._atlasTextures[0].uploadedGlyphs, 2);
  });

  it('rebinds_moved_exact_version_page_without_uploading', () => {
    const { renderer, harness } = createRenderer(2, 2);
    const glyphC = createGlyph(2, 0, 0);
    const page0 = createFakePage(1, 1);
    const page1 = createFakePage(2, 2);
    const page2 = createFakePage(5, 5, [glyphC]);
    const glyphs = new Map([
      [65, createGlyph(0)],
      [67, glyphC]
    ]);
    const fakeAtlas = createFakeAtlas([page0.page, page1.page, page2.page], glyphs);

    renderer.setAtlas(fakeAtlas.atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    renderer.updateCell(0, 1, 67, 0, 0, 0, 'C', 1, 0);
    renderer.render(createRenderModel([1, 1]));

    const internals = getInternals(renderer);
    const page2Handle = internals._atlasTextures[2].texture;

    harness.clearCalls();
    fakeAtlas.setPages([page2.page]);
    fakeAtlas.bumpLayoutVersion();
    glyphs.set(67, createGlyph(0, 0, 0));

    assert.isTrue(renderer.beginFrame());
    renderer.clear();
    renderer.updateCell(0, 0, 67, 0, 0, 0, 'C', 1, 0);
    renderer.render(createRenderModel([1, 0]));

    assert.equal(internals._atlasTextures[0].texture, page2Handle);
    assert.equal(harness.boundTextures[0], page2Handle);
    assert.deepEqual(harness.texImageCalls.filter((call) => !call.isShrink), []);
    assert.deepEqual(harness.texSubImageCalls, []);
    assert.equal(internals._atlasTextures[0].version, 5);
    assert.equal(internals._atlasTextures[0].pageGeneration, 5);
  });

  it('skips_invalidated_destination_slot_with_stale_generation_when_rebinding', () => {
    const { renderer, harness } = createRenderer(2, 2);
    const glyphC = createGlyph(2, 0, 0);
    const page2Glyphs = [glyphC];
    const page0 = createFakePage(1, 1);
    const page1 = createFakePage(2, 2);
    const page2 = createFakePage(5, 5, page2Glyphs);
    const glyphs = new Map([
      [65, createGlyph(0)],
      [67, glyphC]
    ]);
    const fakeAtlas = createFakeAtlas([page0.page, page1.page, page2.page], glyphs);

    renderer.setAtlas(fakeAtlas.atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    renderer.updateCell(0, 1, 67, 0, 0, 0, 'C', 1, 0);
    renderer.render(createRenderModel([1, 1]));

    const internals = getInternals(renderer);
    const livePage2Handle = internals._atlasTextures[2].texture;
    // Simulate an invalidated destination slot that still carries the surviving generation.
    internals._atlasTextures[0].version = -1;
    internals._atlasTextures[0].pageGeneration = 5;

    harness.clearCalls();
    const glyphD = createGlyph(0, 8, 0);
    page2Glyphs.push(glyphD);
    page2.setVersion(9);
    fakeAtlas.setPages([page2.page]);
    fakeAtlas.bumpLayoutVersion();
    glyphs.set(68, glyphD);

    assert.isTrue(renderer.beginFrame());
    renderer.clear();
    renderer.updateCell(0, 0, 68, 0, 0, 0, 'D', 1, 0);
    renderer.render(createRenderModel([1, 0]));

    assert.equal(internals._atlasTextures[0].texture, livePage2Handle);
    assert.equal(harness.boundTextures[0], livePage2Handle);
    assert.deepEqual(harness.texImageCalls.filter((call) => !call.isShrink), []);
    assert.deepEqual(harness.texSubImageCalls, [{ slot: 0, x: 8, y: 0, width: 8, height: 16 }]);
    assert.equal(internals._atlasTextures[0].version, 9);
    assert.equal(internals._atlasTextures[0].uploadedGlyphs, 2);
  });

  it('skips_invalidated_source_slot_with_stale_generation_when_rebinding', () => {
    const { renderer, harness } = createRenderer(2, 2);
    const glyphC = createGlyph(2, 0, 0);
    const page2Glyphs = [glyphC];
    const page0 = createFakePage(1, 1);
    const page1 = createFakePage(2, 2);
    const page2 = createFakePage(5, 5, page2Glyphs);
    const glyphs = new Map([
      [65, createGlyph(0)],
      [67, glyphC]
    ]);
    const fakeAtlas = createFakeAtlas([page0.page, page1.page, page2.page], glyphs);

    renderer.setAtlas(fakeAtlas.atlas);
    renderer.clear();
    renderer.updateCell(0, 0, 65, 0, 0, 0, 'A', 1, 0);
    renderer.updateCell(0, 1, 67, 0, 0, 0, 'C', 1, 0);
    renderer.render(createRenderModel([1, 1]));

    const internals = getInternals(renderer);
    const staleSourceHandle = internals._atlasTextures[1].texture;
    const livePage2Handle = internals._atlasTextures[2].texture;
    // Simulate an earlier invalidated slot holding the same stale generation as live slot 2.
    internals._atlasTextures[1].version = -1;
    internals._atlasTextures[1].pageGeneration = 5;

    harness.clearCalls();
    const glyphD = createGlyph(0, 8, 0);
    page2Glyphs.push(glyphD);
    page2.setVersion(9);
    fakeAtlas.setPages([page2.page]);
    fakeAtlas.bumpLayoutVersion();
    glyphs.set(68, glyphD);

    assert.isTrue(renderer.beginFrame());
    renderer.clear();
    renderer.updateCell(0, 0, 68, 0, 0, 0, 'D', 1, 0);
    renderer.render(createRenderModel([1, 0]));

    assert.equal(internals._atlasTextures[0].texture, livePage2Handle);
    assert.equal(internals._atlasTextures[1].texture, staleSourceHandle);
    assert.equal(harness.boundTextures[0], livePage2Handle);
    assert.deepEqual(harness.texImageCalls.filter((call) => !call.isShrink), []);
    assert.deepEqual(harness.texSubImageCalls, [{ slot: 0, x: 8, y: 0, width: 8, height: 16 }]);
    assert.equal(internals._atlasTextures[0].version, 9);
    assert.equal(internals._atlasTextures[0].uploadedGlyphs, 2);
  });
});