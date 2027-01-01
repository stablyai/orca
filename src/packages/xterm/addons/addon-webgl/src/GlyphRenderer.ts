/**
 * Copyright (c) 2018 The xterm.js authors. All rights reserved.
 * @license MIT
 */
import { TextureAtlas } from './TextureAtlas';
import { IRenderDimensions } from 'browser/renderer/shared/Types';
import { NULL_CELL_CODE } from 'common/buffer/Constants';
import { Disposable, toDisposable } from 'common/Lifecycle';
import { Terminal } from '@xterm/xterm';
import { IRenderModel, IWebGL2RenderingContext, IWebGLVertexArrayObject, type IRasterizedGlyph, type ITextureAtlas, type ITextureAtlasPage } from './Types';
import { createProgram, GLTexture, PROJECTION_MATRIX } from './WebglUtils';
import type { ILogService, IOptionsService } from 'common/services/Services';
import { allowRescaling, throwIfFalsy } from 'browser/renderer/shared/RendererUtils';

interface IVertices {
  attributes: Float32Array;
  count: number;
}

class UploadStaging {
  public readonly buffer: Float32Array;
  public busy = false;

  constructor(public readonly size: number) {
    this.buffer = new Float32Array(size);
  }
}

// A new tab may pass through a different grid before it fits the viewport.
const recentStaging: WeakRef<UploadStaging>[] = [];

function getUploadStaging(size: number): UploadStaging {
  if (typeof WeakRef === 'undefined') {
    return new UploadStaging(size);
  }
  for (let i = 0; i < recentStaging.length; i++) {
    const ref = recentStaging[i];
    const staging = ref.deref();
    if (staging?.size === size) {
      recentStaging.splice(i, 1);
      recentStaging.unshift(ref);
      return staging;
    }
  }
  const staging = new UploadStaging(size);
  recentStaging.unshift(new WeakRef(staging));
  if (recentStaging.length > 4) {
    recentStaging.pop();
  }
  return staging;
}

const enum VertexAttribLocations {
  UNIT_QUAD = 0,
  CELL_POSITION = 1,
  OFFSET = 2,
  SIZE = 3,
  TEXPAGE = 4,
  TEXCOORD = 5,
  TEXSIZE = 6
}

const vertexShaderSource = `#version 300 es
layout (location = ${VertexAttribLocations.UNIT_QUAD}) in vec2 a_unitquad;
layout (location = ${VertexAttribLocations.CELL_POSITION}) in vec2 a_cellpos;
layout (location = ${VertexAttribLocations.OFFSET}) in vec2 a_offset;
layout (location = ${VertexAttribLocations.SIZE}) in vec2 a_size;
layout (location = ${VertexAttribLocations.TEXPAGE}) in float a_texpage;
layout (location = ${VertexAttribLocations.TEXCOORD}) in vec2 a_texcoord;
layout (location = ${VertexAttribLocations.TEXSIZE}) in vec2 a_texsize;

uniform mat4 u_projection;
uniform vec2 u_resolution;

out vec2 v_texcoord;
flat out int v_texpage;

void main() {
  vec2 zeroToOne = (a_offset / u_resolution) + a_cellpos + (a_unitquad * a_size);
  gl_Position = u_projection * vec4(zeroToOne, 0.0, 1.0);
  v_texpage = int(a_texpage);
  v_texcoord = a_texcoord + a_unitquad * a_texsize;
}`;

function createFragmentShaderSource(maxFragmentShaderTextureUnits: number): string {
  let textureConditionals = '';
  for (let i = 1; i < maxFragmentShaderTextureUnits; i++) {
    textureConditionals += ` else if (v_texpage == ${i}) { outColor = texture(u_texture[${i}], v_texcoord); }`;
  }
  // A v_texpage beyond the sampler budget matches no branch above. Leaving outColor unwritten
  // is undefined behaviour in GLSL ES and paints garbage, so fall through to transparent.
  return (`#version 300 es
precision lowp float;

in vec2 v_texcoord;
flat in int v_texpage;

uniform sampler2D u_texture[${maxFragmentShaderTextureUnits}];

out vec4 outColor;

void main() {
  if (v_texpage == 0) {
    outColor = texture(u_texture[0], v_texcoord);
  } ${textureConditionals} else { outColor = vec4(0.0, 0.0, 0.0, 0.0); }
}`);
}

const enum Constants {
  INDICES_PER_CELL = 11,
  BYTES_PER_CELL = INDICES_PER_CELL * 4/* Float32Array.BYTES_PER_ELEMENT */,
  CELL_POSITION_INDICES = 2
}

// Work variables to avoid garbage collection
let $i = 0;
let $glyph: IRasterizedGlyph | undefined = undefined;
let $leftCellPadding = 0;
let $clippedPixels = 0;

export class GlyphRenderer extends Disposable {
  private readonly _program: WebGLProgram;
  private readonly _vertexArrayObject: IWebGLVertexArrayObject;
  private readonly _projectionLocation: WebGLUniformLocation;
  private readonly _resolutionLocation: WebGLUniformLocation;
  private readonly _textureLocation: WebGLUniformLocation;
  private readonly _atlasTextures: GLTexture[];
  private readonly _attributesBuffer: WebGLBuffer;

  private _atlas: ITextureAtlas | undefined;
  private _lastSeenPageLayoutVersion: number = -1;
  private _pageOverflowWarned: boolean = false;
  // High-water mark (max uploaded slot + 1) because atlas pages are uploaded on demand.
  private _uploadedTextureCount: number = 0;
  private _rowUsedPages = new Uint32Array(0);
  private _firstDirtyRow = 0;
  private _lastDirtyRow = 0;
  private _gapStart = 0;
  private _gapEnd = 0;
  private _uploadedLength = 0;
  #staging = new UploadStaging(0);
  // Orca: vertex index, room, advance and room if a space of each glyph in the current Indic phrase.
  private readonly _phrase: number[] = [];
  private readonly _vertices: IVertices = {
    count: 0,
    attributes: new Float32Array(0)
  };

  constructor(
    private readonly _terminal: Terminal,
    private readonly _gl: IWebGL2RenderingContext,
    private _dimensions: IRenderDimensions,
    private readonly _optionsService: IOptionsService,
    private readonly _logService: ILogService
  ) {
    super();

    const gl = this._gl;

    if (TextureAtlas.maxAtlasPages === undefined) {
      // Typically 8 or 16
      TextureAtlas.maxAtlasPages = Math.min(32, throwIfFalsy(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number | null));
      // Almost all clients will support >= 4096
      TextureAtlas.maxTextureSize = throwIfFalsy(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number | null);
    }

    this._program = throwIfFalsy(createProgram(gl, vertexShaderSource, createFragmentShaderSource(TextureAtlas.maxAtlasPages), this._logService));
    this._register(toDisposable(() => gl.deleteProgram(this._program)));

    // Uniform locations
    this._projectionLocation = throwIfFalsy(gl.getUniformLocation(this._program, 'u_projection'));
    this._resolutionLocation = throwIfFalsy(gl.getUniformLocation(this._program, 'u_resolution'));
    this._textureLocation = throwIfFalsy(gl.getUniformLocation(this._program, 'u_texture'));

    // Create and set the vertex array object
    const vertexArrayObject = this._vertexArrayObject = gl.createVertexArray();
    this._register(toDisposable(() => gl.deleteVertexArray(vertexArrayObject)));
    gl.bindVertexArray(vertexArrayObject);

    // Setup a_unitquad, this defines the 4 vertices of a rectangle
    const unitQuadVertices = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
    const unitQuadVerticesBuffer = gl.createBuffer();
    this._register(toDisposable(() => gl.deleteBuffer(unitQuadVerticesBuffer)));
    gl.bindBuffer(gl.ARRAY_BUFFER, unitQuadVerticesBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, unitQuadVertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(VertexAttribLocations.UNIT_QUAD);
    gl.vertexAttribPointer(VertexAttribLocations.UNIT_QUAD, 2, this._gl.FLOAT, false, 0, 0);

    // Setup the unit quad element array buffer, this points to indices in
    // unitQuadVertices to allow is to draw 2 triangles from the vertices via a
    // triangle strip
    const unitQuadElementIndices = new Uint8Array([0, 1, 2, 3]);
    const elementIndicesBuffer = gl.createBuffer();
    this._register(toDisposable(() => gl.deleteBuffer(elementIndicesBuffer)));
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, elementIndicesBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, unitQuadElementIndices, gl.STATIC_DRAW);

    // Setup attributes
    this._attributesBuffer = throwIfFalsy(gl.createBuffer());
    this._register(toDisposable(() => gl.deleteBuffer(this._attributesBuffer)));
    gl.bindBuffer(gl.ARRAY_BUFFER, this._attributesBuffer);
    gl.enableVertexAttribArray(VertexAttribLocations.OFFSET);
    gl.vertexAttribPointer(VertexAttribLocations.OFFSET, 2, gl.FLOAT, false, Constants.BYTES_PER_CELL, 0);
    gl.vertexAttribDivisor(VertexAttribLocations.OFFSET, 1);
    gl.enableVertexAttribArray(VertexAttribLocations.SIZE);
    gl.vertexAttribPointer(VertexAttribLocations.SIZE, 2, gl.FLOAT, false, Constants.BYTES_PER_CELL, 2 * Float32Array.BYTES_PER_ELEMENT);
    gl.vertexAttribDivisor(VertexAttribLocations.SIZE, 1);
    gl.enableVertexAttribArray(VertexAttribLocations.TEXPAGE);
    gl.vertexAttribPointer(VertexAttribLocations.TEXPAGE, 1, gl.FLOAT, false, Constants.BYTES_PER_CELL, 4 * Float32Array.BYTES_PER_ELEMENT);
    gl.vertexAttribDivisor(VertexAttribLocations.TEXPAGE, 1);
    gl.enableVertexAttribArray(VertexAttribLocations.TEXCOORD);
    gl.vertexAttribPointer(VertexAttribLocations.TEXCOORD, 2, gl.FLOAT, false, Constants.BYTES_PER_CELL, 5 * Float32Array.BYTES_PER_ELEMENT);
    gl.vertexAttribDivisor(VertexAttribLocations.TEXCOORD, 1);
    gl.enableVertexAttribArray(VertexAttribLocations.TEXSIZE);
    gl.vertexAttribPointer(VertexAttribLocations.TEXSIZE, 2, gl.FLOAT, false, Constants.BYTES_PER_CELL, 7 * Float32Array.BYTES_PER_ELEMENT);
    gl.vertexAttribDivisor(VertexAttribLocations.TEXSIZE, 1);
    gl.enableVertexAttribArray(VertexAttribLocations.CELL_POSITION);
    gl.vertexAttribPointer(VertexAttribLocations.CELL_POSITION, 2, gl.FLOAT, false, Constants.BYTES_PER_CELL, 9 * Float32Array.BYTES_PER_ELEMENT);
    gl.vertexAttribDivisor(VertexAttribLocations.CELL_POSITION, 1);

    // Setup static uniforms
    gl.useProgram(this._program);
    const textureUnits = new Int32Array(TextureAtlas.maxAtlasPages);
    for (let i = 0; i < TextureAtlas.maxAtlasPages; i++) {
      textureUnits[i] = i;
    }
    gl.uniform1iv(this._textureLocation, textureUnits);
    gl.uniformMatrix4fv(this._projectionLocation, false, PROJECTION_MATRIX);

    // Setup 1x1 red pixel textures for all potential atlas pages, if one of these invalid textures
    // is ever drawn it will show characters as red rectangles.
    this._atlasTextures = [];
    for (let i = 0; i < TextureAtlas.maxAtlasPages; i++) {
      const glTexture = new GLTexture(throwIfFalsy(gl.createTexture()));
      this._register(toDisposable(() => gl.deleteTexture(glTexture.texture)));
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, glTexture.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 0, 0, 255]));
      this._atlasTextures[i] = glTexture;
    }

    // Allow drawing of transparent texture
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    // Set viewport
    this.handleResize();
  }

  /**
   * Call when a frame is being drawn. Returns whether the full model must be rebuilt before
   * rendering this frame because the atlas page layout changed since this renderer last drew.
   */
  public beginFrame(): boolean {
    if (!this._atlas) {
      return true;
    }
    this._atlas.beginFrame();
    if (this._atlas.pageLayoutVersion !== this._lastSeenPageLayoutVersion) {
      this._lastSeenPageLayoutVersion = this._atlas.pageLayoutVersion;
      this._rebindMovedPages(this._atlas);
      return true;
    }
    return false;
  }

  private _rebindMovedPages(atlas: ITextureAtlas): void {
    // Removing merged pages shifts surviving pages left; match live slots by generation for texSubImage2D reuse.
    const gl = this._gl;
    const textures = this._atlasTextures;
    const count = Math.min(atlas.pages.length, this._uploadedTextureCount);
    for (let i = 0; i < count; i++) {
      const generation = atlas.pages[i].generation;
      if (textures[i].version !== -1 && textures[i].pageGeneration === generation) {
        continue;
      }
      for (let j = i + 1; j < this._uploadedTextureCount; j++) {
        if (textures[j].version === -1 || textures[j].pageGeneration !== generation) {
          continue;
        }
        const previous = textures[i];
        textures[i] = textures[j];
        textures[j] = previous;
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, textures[i].texture);
        gl.activeTexture(gl.TEXTURE0 + j);
        gl.bindTexture(gl.TEXTURE_2D, textures[j].texture);
        break;
      }
    }
  }

  public markRowsDirty(start: number, end: number, gapStart = 0, gapEnd = 0): void {
    this._gapStart = this._lastDirtyRow < 0 ? gapStart : 0;
    this._gapEnd = this._lastDirtyRow < 0 ? gapEnd : 0;
    this._firstDirtyRow = Math.min(this._firstDirtyRow, start);
    this._lastDirtyRow = Math.max(this._lastDirtyRow, end);
  }

  public updateCell(x: number, y: number, code: number, bg: number, fg: number, ext: number, chars: string, width: number, lastBg: number): void {
    // Since this function is called for every cell (`rows*cols`), it must be very optimized. It
    // should not instantiate any variables unless a new glyph is drawn to the cache where the
    // slight slowdown is acceptable for the developer ergonomics provided as it's a one-off for
    // each glyph.
    this._updateCell(this._vertices.attributes, x, y, code, bg, fg, ext, chars, width, lastBg);
  }

  // Orca: add the glyph that updateCell just placed to the current Indic phrase.
  public addToPhrase(x: number, y: number, width: number, isSpace: boolean): void {
    const room = width * this._dimensions.device.cell.width;
    this._phrase.push((y * this._terminal.cols + x) * Constants.INDICES_PER_CELL, room, $glyph?.advance ?? room, isSpace ? room : 0);
  }

  // Orca: set the phrase's glyphs side by side. One that needs more than its cells is narrowed
  // evenly, and one that needs less leaves the rest to its space, or empty at its end if it has none.
  public fitPhrase(): void {
    const phrase = this._phrase;
    const array = this._vertices.attributes;
    const left = this._dimensions.device.char.left;
    let room = 0;
    let advance = 0;
    let spaces = 0;
    for (let k = 0; k < phrase.length; k += 4) {
      room += phrase[k + 1];
      advance += phrase[k + 2];
      spaces += phrase[k + 3];
    }
    const letterScale = Math.min(1, room / advance);
    const spaceScale = letterScale + Math.max(0, room - advance) / spaces;
    let shift = left;
    for (let k = 0; k < phrase.length; k += 4) {
      const scale = phrase[k + 3] ? spaceScale : letterScale;
      // Unscaled letters stay sharp on whole pixels.
      array[phrase[k]] = (array[phrase[k]] - left) * scale + (scale === 1 ? Math.round(shift) : shift);
      array[phrase[k] + 2] *= scale;
      shift += phrase[k + 2] * scale - phrase[k + 1];
    }
    phrase.length = 0;
  }

  private _updateCell(array: Float32Array, x: number, y: number, code: number | undefined, bg: number, fg: number, ext: number, chars: string, width: number, lastBg: number): void {
    $i = (y * this._terminal.cols + x) * Constants.INDICES_PER_CELL;

    // Exit early if this is a null character, allow space character to continue as it may have
    // underline/strikethrough styles
    if (code === NULL_CELL_CODE || code === undefined/* This is used for the right side of wide chars */) {
      array.fill(0, $i, $i + Constants.INDICES_PER_CELL - 1 - Constants.CELL_POSITION_INDICES);
      return;
    }

    if (!this._atlas) {
      return;
    }

    // Get the glyph
    if (chars && chars.length > 1) {
      $glyph = this._atlas.getRasterizedGlyphCombinedChar(chars, bg, fg, ext, false, this._terminal.element);
    } else {
      $glyph = this._atlas.getRasterizedGlyph(code, bg, fg, ext, false, this._terminal.element);
    }

    $leftCellPadding = Math.floor((this._dimensions.device.cell.width - this._dimensions.device.char.width) / 2);
    if (bg !== lastBg && $glyph.offset.x > $leftCellPadding) {
      $clippedPixels = $glyph.offset.x - $leftCellPadding;
      // a_origin
      array[$i    ] = -($glyph.offset.x - $clippedPixels) + this._dimensions.device.char.left;
      array[$i + 1] = -$glyph.offset.y + this._dimensions.device.char.top;
      // a_size
      array[$i + 2] = ($glyph.size.x - $clippedPixels) / this._dimensions.device.canvas.width;
      array[$i + 3] = $glyph.size.y / this._dimensions.device.canvas.height;
      // a_texpage
      array[$i + 4] = $glyph.texturePage;
      // a_texcoord
      array[$i + 5] = $glyph.texturePositionClipSpace.x + $clippedPixels / this._atlas.pages[$glyph.texturePage].canvas.width;
      array[$i + 6] = $glyph.texturePositionClipSpace.y;
      // a_texsize
      array[$i + 7] = $glyph.sizeClipSpace.x - $clippedPixels / this._atlas.pages[$glyph.texturePage].canvas.width;
      array[$i + 8] = $glyph.sizeClipSpace.y;
    } else {
      // a_origin
      array[$i    ] = -$glyph.offset.x + this._dimensions.device.char.left;
      array[$i + 1] = -$glyph.offset.y + this._dimensions.device.char.top;
      // a_size
      array[$i + 2] = $glyph.size.x / this._dimensions.device.canvas.width;
      array[$i + 3] = $glyph.size.y / this._dimensions.device.canvas.height;
      // a_texpage
      array[$i + 4] = $glyph.texturePage;
      // a_texcoord
      array[$i + 5] = $glyph.texturePositionClipSpace.x;
      array[$i + 6] = $glyph.texturePositionClipSpace.y;
      // a_texsize
      array[$i + 7] = $glyph.sizeClipSpace.x;
      array[$i + 8] = $glyph.sizeClipSpace.y;
    }
    // a_cellpos only changes on resize

    // Reduce scale horizontally for wide glyphs printed in cells that would overlap with the
    // following cell (ie. the width is not 2). Orca: fitPhrase narrows Indic glyphs instead.
    if ($glyph.advance === undefined && this._optionsService.rawOptions.rescaleOverlappingGlyphs) {
      if (allowRescaling(code, width, $glyph.size.x, this._dimensions.device.cell.width, this._dimensions.device.char.left - $glyph.offset.x)) {
        array[$i + 2] = (this._dimensions.device.cell.width - 1) / this._dimensions.device.canvas.width; // - 1 to improve readability
        array[$i] = Math.min(Math.max(array[$i], 0), 1);
      }
    }
  }

  public clear(): void {
    const terminal = this._terminal;
    const newCount = terminal.cols * terminal.rows * Constants.INDICES_PER_CELL;

    this._firstDirtyRow = 0;
    this._lastDirtyRow = terminal.rows - 1;
    this._gapStart = this._gapEnd = 0;
    if (this._rowUsedPages.length !== terminal.rows) {
      this._rowUsedPages = new Uint32Array(terminal.rows);
    } else {
      this._rowUsedPages.fill(0);
    }

    // Clear vertices
    if (this._vertices.count !== newCount) {
      this._vertices.attributes = new Float32Array(newCount);
      this.#staging = getUploadStaging(newCount);
    } else {
      this._vertices.attributes.fill(0);
      if (!this.#staging.busy) {
        this.#staging.buffer.fill(0);
      }
    }
    this._vertices.count = newCount;
    let i = 0;
    for (let y = 0; y < terminal.rows; y++) {
      for (let x = 0; x < terminal.cols; x++) {
        this._vertices.attributes[i + 9] = x / terminal.cols;
        this._vertices.attributes[i + 10] = y / terminal.rows;
        i += Constants.INDICES_PER_CELL;
      }
    }
  }

  public handleResize(): void {
    const gl = this._gl;
    gl.useProgram(this._program);
    gl.viewport(0, 0, this._dimensions.device.canvas.width, this._dimensions.device.canvas.height);
    gl.uniform2f(this._resolutionLocation, this._dimensions.device.canvas.width, this._dimensions.device.canvas.height);
    this.clear();
  }

  public render(renderModel: IRenderModel): void {
    if (!this._atlas) {
      return;
    }

    const gl = this._gl;

    gl.useProgram(this._program);
    gl.bindVertexArray(this._vertexArrayObject);

    this._uploadVertices(renderModel.lineLengths);

    const lineLengths = renderModel.lineLengths;
    let usedPagesMask = 0;
    for (let y = 0; y < lineLengths.length; y++) {
      if (lineLengths[y] > 0) {
        usedPagesMask |= this._rowUsedPages[y];
      }
    }

    // Upload only atlas pages referenced by non-empty rows (usedPagesMask) when their version
    // changes; AtlasPage.version is globally monotonic, so a page swap at the same index matches
    // the same comparison. Unreferenced slots holding a replaced page generation are released to 1x1.
    // Clamp defensively in case the atlas unexpectedly exceeds texture capacity.
    const pageCount = Math.min(this._atlas.pages.length, this._atlasTextures.length);
    if (this._atlas.pages.length > this._atlasTextures.length && !this._pageOverflowWarned) {
      this._pageOverflowWarned = true;
      this._logService.warn(`Atlas page count (${this._atlas.pages.length}) exceeds the renderer's texture capacity (${this._atlasTextures.length}), some glyphs will not render correctly`);
    }
    for (let i = 0; i < pageCount; i++) {
      const page = this._atlas.pages[i];
      const texture = this._atlasTextures[i];
      if ((usedPagesMask & (1 << i)) !== 0) {
        if (page.version !== texture.version) {
          this._bindAtlasPageTexture(gl, this._atlas, i);
          this._uploadedTextureCount = Math.max(this._uploadedTextureCount, i + 1);
        }
      } else if (i < this._uploadedTextureCount && texture.pageGeneration !== -1 && texture.pageGeneration !== page.generation) {
        this._releaseAtlasTexture(gl, i);
      }
    }
    // Merging or evicting pages shrinks the page list, release the textures of pages that no
    // longer exist as they would otherwise keep their full size in GPU memory until reused.
    for (let i = pageCount; i < this._uploadedTextureCount; i++) {
      this._releaseAtlasTexture(gl, i);
    }
    if (pageCount < this._uploadedTextureCount) {
      this._uploadedTextureCount = pageCount;
    }

    // Draw the viewport
    gl.drawElementsInstanced(gl.TRIANGLE_STRIP, 4, gl.UNSIGNED_BYTE, 0, this._uploadedLength / Constants.INDICES_PER_CELL);
  }

  private _uploadVertices(lineLengths: Uint32Array): void {
    if (this._lastDirtyRow < 0) {
      return;
    }
    let first = this._firstDirtyRow;
    let last = this._lastDirtyRow;
    let length = 0;
    let offset = 0;
    for (let y = 0; y < lineLengths.length; y++) {
      if (y === first) {
        offset = length;
      }
      length += lineLengths[y] * Constants.INDICES_PER_CELL;
    }

    // A different total shifts the packed rows below the edit, so replace the entire buffer.
    if (length !== this._uploadedLength) {
      first = 0;
      last = lineLengths.length - 1;
      offset = 0;
    }

    const gl = this._gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this._attributesBuffer);
    // Keep re-entrant WebGL wrappers from overwriting an upload in progress.
    const staging = this.#staging.busy ? new UploadStaging(this._vertices.count) : this.#staging;
    const activeBuffer = staging.buffer;
    staging.busy = true;
    try {
      if (this._gapEnd > 0 && length === this._uploadedLength) {
        let skippedCells = 0;
        for (let y = this._gapStart; y < this._gapEnd; y++) {
          skippedCells += lineLengths[y];
        }
        // Bound the number of writes and keep short gaps in one upload.
        if (skippedCells >= 1024) {
          offset += this._uploadRows(activeBuffer, lineLengths, first, this._gapStart - 1, offset, length);
          offset += skippedCells * Constants.INDICES_PER_CELL;
          first = this._gapEnd;
        }
      }
      this._uploadRows(activeBuffer, lineLengths, first, last, offset, length);
    } finally {
      staging.busy = false;
    }
    this._uploadedLength = length;
    this._firstDirtyRow = lineLengths.length;
    this._lastDirtyRow = -1;
  }

  private _uploadRows(activeBuffer: Float32Array, lineLengths: Uint32Array, first: number, last: number, offset: number, length: number): number {
    const gl = this._gl;
    const attributes = this._vertices.attributes;
    const cols = this._terminal.cols;
    // WebGL copies the fully overwritten prefix synchronously. No pane reads a previous upload.
    let count = 0;
    for (let y = first; y <= last; y++) {
      const start = y * cols * Constants.INDICES_PER_CELL;
      const rowEnd = start + lineLengths[y] * Constants.INDICES_PER_CELL;
      const row = attributes.subarray(start, rowEnd);
      activeBuffer.set(row, count);
      count += row.length;
      let mask = 0;
      for (let cell = start; cell < rowEnd; cell += Constants.INDICES_PER_CELL) {
        if (attributes[cell + 2] !== 0 && attributes[cell + 3] !== 0) {
          const page = attributes[cell + 4];
          if (page >= 0 && page < 32) {
            mask |= 1 << page;
          }
        }
      }
      this._rowUsedPages[y] = mask;
    }

    if (count === length) {
      gl.bufferData(gl.ARRAY_BUFFER, activeBuffer.subarray(0, count), gl.STREAM_DRAW);
    } else if (count > 0) {
      gl.bufferSubData(gl.ARRAY_BUFFER, offset * Float32Array.BYTES_PER_ELEMENT, activeBuffer.subarray(0, count));
    }
    return count;
  }

  public setAtlas(atlas: ITextureAtlas): void {
    // A grid resize clears the drawing buffer, but keeps the context's textures.
    if (this._atlas !== atlas) {
      this.invalidateAtlasTextures();
    }
    this._atlas = atlas;
    this._lastSeenPageLayoutVersion = -1;
  }

  public invalidateAtlasTextures(): void {
    for (const glTexture of this._atlasTextures) {
      glTexture.version = -1;
    }
  }

  private _releaseAtlasTexture(gl: IWebGL2RenderingContext, i: number): void {
    const texture = this._atlasTextures[i];
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, texture.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 0, 0, 255]));
    texture.version = -1;
    texture.pageGeneration = -1;
    texture.uploadedGlyphs = 0;
  }

  private _bindAtlasPageTexture(gl: IWebGL2RenderingContext, atlas: ITextureAtlas, i: number): void {
    const page = atlas.pages[i];
    const texture = this._atlasTextures[i];
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, texture.texture);
    if (!this._tryUploadNewGlyphs(gl as WebGL2RenderingContext, page, texture)) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, page.canvas);
    }
    texture.version = page.version;
    texture.pageGeneration = page.generation;
    texture.uploadedGlyphs = page.glyphs.length;
  }

  private _tryUploadNewGlyphs(gl: WebGL2RenderingContext, page: ITextureAtlasPage, texture: GLTexture): boolean {
    // Hidden panes can shrink a texture to 1x1 and mark it invalid while the shared page grows.
    if (texture.version === -1 || texture.pageGeneration !== page.generation || texture.uploadedGlyphs >= page.glyphs.length) {
      return false;
    }

    const { width, height } = page.canvas;
    let left = width;
    let top = height;
    let right = 0;
    let bottom = 0;
    for (let i = texture.uploadedGlyphs; i < page.glyphs.length; i++) {
      const { texturePosition, size } = page.glyphs[i];
      left = Math.min(left, texturePosition.x);
      top = Math.min(top, texturePosition.y);
      right = Math.max(right, texturePosition.x + size.x);
      bottom = Math.max(bottom, texturePosition.y + size.y);
    }
    // putImageData clips at the canvas edge, but WebGL rejects out-of-bounds subimages.
    if (left < 0 || top < 0 || right > width || bottom > height || right <= left || bottom <= top) {
      return false;
    }

    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, left);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, top);
    try {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, left, top, right - left, bottom - top, gl.RGBA, gl.UNSIGNED_BYTE, page.canvas);
    } finally {
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    }
    return true;
  }

  public setDimensions(dimensions: IRenderDimensions): void {
    this._dimensions = dimensions;
  }
}
