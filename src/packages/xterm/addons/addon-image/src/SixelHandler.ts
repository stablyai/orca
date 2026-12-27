/**
 * Copyright (c) 2020, 2023 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { SixelImageStorage } from './SixelImageStorage';
import { IDcsHandler, IParams, IImageAddonOptions, ITerminalExt, AttributeData, IResetHandler, ReadonlyColorSet } from './Types';
import { toRGBA8888, BIG_ENDIAN, PALETTE_ANSI_256, PALETTE_VT340_COLOR } from 'sixel/lib/Colors';
import { RGBA8888 } from 'sixel/lib/Types';
import { ImageRenderer } from './ImageRenderer';

import { DecoderAsync, Decoder } from 'sixel/lib/Decoder';
import { LIMITS } from 'sixel/lib/wasm';

// always free decoder ressources after decoding if it exceeds this limit
const MEM_PERMA_LIMIT = 4194304; // 1024 pixels * 1024 pixels * 4 channels = 4MB

// custom default palette: VT340 (lower 16 colors) + ANSI256 (up to 256) + zeroed (up to 4096)
const DEFAULT_PALETTE = PALETTE_ANSI_256;
DEFAULT_PALETTE.set(PALETTE_VT340_COLOR);

// Why pooled: every decoder owns a wasm memory, and V8 caps live wasm memories
// per process (~124 in a sandboxed renderer). Terminals borrow a decoder only
// while a SIXEL sequence is open, so idle terminals hold none.
const MAX_IDLE_DECODERS = 2;
const idleDecoders = new Map<number, Decoder[]>();
let poolPrimed = false;

function primeDecoderPool(memoryLimit: number): void {
  if (poolPrimed) return;
  poolPrimed = true;
  // Async compile once, off the parser's hot path; later decoders reuse the cached module.
  DecoderAsync({ memoryLimit, palette: DEFAULT_PALETTE }).then(
    d => releaseDecoder(d, memoryLimit),
    () => { poolPrimed = false; }
  );
}

function acquireDecoder(memoryLimit: number): Decoder {
  return idleDecoders.get(memoryLimit)?.pop() ?? new Decoder({ memoryLimit, palette: DEFAULT_PALETTE });
}

function releaseDecoder(dec: Decoder, memoryLimit: number): void {
  if (dec.memoryUsage > MEM_PERMA_LIMIT) {
    dec.release();
  }
  const idle = idleDecoders.get(memoryLimit) ?? [];
  if (idle.length < MAX_IDLE_DECODERS) {
    idle.push(dec);
    idleDecoders.set(memoryLimit, idle);
  }
}


export class SixelHandler implements IDcsHandler, IResetHandler {
  private _size = 0;
  private _aborted = false;
  private _dec: Decoder | undefined;
  private _decMemoryLimit = 0;
  // Color registers outlive a single image, so they live here rather than in a pooled decoder.
  private readonly _palette = new Uint32Array(LIMITS.PALETTE_SIZE);

  constructor(
    private readonly _opts: IImageAddonOptions,
    private readonly _storage: SixelImageStorage,
    private readonly _coreTerminal: ITerminalExt
  ) {
    this._palette.set(DEFAULT_PALETTE);
    primeDecoderPool(this._opts.pixelLimit * 4);
  }

  public reset(): void {
    this._returnDecoder();
    this._palette.fill(0);
    this._palette.set(DEFAULT_PALETTE);
  }

  public hook(params: IParams): void {
    this._size = 0;
    this._aborted = false;
    this._returnDecoder();
    const memoryLimit = this._opts.pixelLimit * 4;
    try {
      this._dec = acquireDecoder(memoryLimit);
    } catch (e) {
      // Why: exhausting wasm memory must drop this image, not throw out of the parser and wedge the write queue.
      console.warn(`SIXEL: could not allocate decoder - ${e}`);
      this._aborted = true;
      return;
    }
    this._decMemoryLimit = memoryLimit;
    const fillColor = params.params[1] === 1 ? 0 : extractActiveBg(
      this._coreTerminal._core._inputHandler._curAttrData,
      this._coreTerminal._core._themeService?.colors);
    this._dec.init(fillColor, this._palette, this._opts.sixelPaletteLimit);
  }

  private _returnDecoder(): void {
    const dec = this._dec;
    if (!dec) return;
    this._dec = undefined;
    this._palette.set(dec.palette);
    releaseDecoder(dec, this._decMemoryLimit);
  }

  public put(data: Uint32Array, start: number, end: number): void {
    if (this._aborted || !this._dec) {
      return;
    }
    this._size += end - start;
    if (this._size > this._opts.sixelSizeLimit) {
      console.warn(`SIXEL: too much data, aborting`);
      this._aborted = true;
      this._dec.release();
      return;
    }
    try {
      this._dec.decode(data, start, end);
    } catch (e) {
      console.warn(`SIXEL: error while decoding image - ${e}`);
      this._aborted = true;
      this._dec.release();
    }
  }

  public unhook(success: boolean): boolean | Promise<boolean> {
    try {
      return this._unhook(success);
    } finally {
      this._returnDecoder();
    }
  }

  private _unhook(success: boolean): boolean {
    if (this._aborted || !success || !this._dec) {
      return true;
    }

    const width = this._dec.width;
    const height = this._dec.height;

    // partial fix for https://github.com/jerch/xterm-addon-image/issues/37
    if (!width || !height) {
      if (height) {
        this._storage.advanceCursor(height);
      }
      return true;
    }

    const canvas = ImageRenderer.createCanvas(undefined, width, height);
    canvas.getContext('2d')?.putImageData(new ImageData(this._dec.data8 as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
    this._storage.addImage(canvas);
    return true;
  }
}


/**
 * Some helpers to extract current terminal colors.
 */

// get currently active background color from terminal
// also respect INVERSE setting
function extractActiveBg(attr: AttributeData, colors: ReadonlyColorSet | undefined): RGBA8888 {
  let bg = 0;
  if (!colors) {
    // FIXME: theme service is prolly not available yet,
    // happens if .open() was not called yet (bug in core?)
    return bg;
  }
  if (attr.isInverse()) {
    if (attr.isFgDefault()) {
      bg = convertLe(colors.foreground.rgba);
    } else if (attr.isFgRGB()) {
      const t = (attr.constructor as typeof AttributeData).toColorRGB(attr.getFgColor());
      bg = toRGBA8888(...t);
    } else {
      bg = convertLe(colors.ansi[attr.getFgColor()].rgba);
    }
  } else {
    if (attr.isBgDefault()) {
      bg = convertLe(colors.background.rgba);
    } else if (attr.isBgRGB()) {
      const t = (attr.constructor as typeof AttributeData).toColorRGB(attr.getBgColor());
      bg = toRGBA8888(...t);
    } else {
      bg = convertLe(colors.ansi[attr.getBgColor()].rgba);
    }
  }
  return bg;
}

// rgba values on the color managers are always in BE, thus convert to LE
function convertLe(color: number): RGBA8888 {
  if (BIG_ENDIAN) return color;
  return (color & 0xFF) << 24 | (color >>> 8 & 0xFF) << 16 | (color >>> 16 & 0xFF) << 8 | color >>> 24 & 0xFF;
}
