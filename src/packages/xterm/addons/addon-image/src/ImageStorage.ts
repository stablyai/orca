/**
 * Copyright (c) 2020 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { IDisposable } from '@xterm/xterm';
import { ImageRenderer } from './ImageRenderer';
import type {
  ITerminalExt, IImageAddonOptions, IImageSpec, ICellSize, IAddImageOpts, IPlacedRow
} from './Types';
import type { IBufferLine } from 'common/buffer/Types';
import { CellData } from 'common/buffer/CellData';

// fallback default cell size
export const CELL_SIZE_DEFAULT: ICellSize = {
  width: 7,
  height: 14
};

class ImageTileInfo {
  constructor(
    public imageId = -1,
    public tileId = -1) {
  }
}

export interface IVirtualImageTile {
  imageId: number;
  tileId: number;
  tileRow: number;
}

export interface IImageCellCapture {
  hasImageAt(x: number, y: number): boolean;
  readImageAt(x: number, y: number): HTMLCanvasElement | undefined;
}

/**
 * ImageStorage - extension of CoreTerminal:
 * - hold image data
 * - write/read image data to/from buffer
 *
 * TODO: image composition for overwrites
 */
export class ImageStorage implements IDisposable {
  // storage
  private _images: Map<number, IImageSpec> = new Map();
  // Placeholder images not seen on screen yet: clients may upload several before they print the cells that show them.
  private readonly _awaitingCells: Set<number> = new Set();
  // Keyed by line object, so rows follow scroll regions, line inserts and scrollback like cells do.
  private readonly _placedRows: WeakMap<IBufferLine, IPlacedRow[]> = new WeakMap();
  private readonly _trimListeners: Map<'alternate' | 'normal', IDisposable> = new Map();
  private _insertTrims = false;
  // last used id
  private _lastId = 0;
  // whether a full clear happened before
  private _fullyCleared = false;
  // whether render should do a full clear
  private _needsFullClear = false;
  // hard limit of stored pixels (fallback limit of 10 MB)
  private _pixelLimit: number = 2500000;
  private _workCell: CellData = new CellData();

  private _viewportMetrics: { cols: number, rows: number };
  public onImageAdded: (() => void) | undefined;
  public onImageDeleted: ((storageId: number) => void) | undefined;
  // Placeholder cells carry image references in text and colors, not tile attributes.
  public onRenderLine: ((line: IBufferLine, row: number, cols: number) => void) | undefined;
  public onResolveVirtualTile: ((line: IBufferLine, col: number, row: number, cols: number) => IVirtualImageTile | undefined) | undefined;
  public onCollectVisibleImages: ((line: IBufferLine, cols: number, ids: Set<number>) => void) | undefined;

  constructor(
    private _terminal: ITerminalExt,
    private _renderer: ImageRenderer,
    private _opts: IImageAddonOptions
  ) {
    try {
      this.setLimit(this._opts.storageLimit);
    } catch (e: unknown) {
      if (e instanceof Error) {
        console.error(e.message);
      }
      console.warn(`storageLimit is set to ${this.getLimit()} MB`);
    }
    this._viewportMetrics = {
      cols: this._terminal.cols,
      rows: this._terminal.rows
    };
  }

  public dispose(): void {
    this.reset();
    for (const listener of this._trimListeners.values()) listener.dispose();
  }

  public reset(): void {
    for (const id of [...this._images.keys()]) {
      this.deleteImage(id);
    }
    this._renderer.clearAll();
  }

  public getLimit(): number {
    return this._pixelLimit * 4 / 1000000;
  }

  public setLimit(value: number): void {
    if (value < 0.5 || value > 1000) {
      throw RangeError('invalid storageLimit, should be at least 0.5 MB and not exceed 1G');
    }
    this._pixelLimit = (value / 4 * 1000000) >>> 0;
    this._evictImages(0);
  }

  public getUsage(): number {
    return this._getStoredPixels() * 4 / 1000000;
  }

  private _getStoredPixels(): number {
    let storedPixels = 0;
    for (const spec of this._images.values()) {
      if (spec.orig) {
        storedPixels += spec.orig.width * spec.orig.height;
        if (spec.actual && spec.actual !== spec.orig) {
          storedPixels += spec.actual.width * spec.actual.height;
        }
      }
    }
    return storedPixels;
  }

  private _delImg(id: number): void {
    const spec = this._images.get(id);
    if (!spec) return;
    this._images.delete(id);
    this._awaitingCells.delete(id);
    // FIXME: really ugly workaround to get bitmaps deallocated :(
    if (window.ImageBitmap && spec.orig instanceof ImageBitmap) {
      spec.orig.close();
    }
    this.onImageDeleted?.(id);
    this._renderer.refreshAll();
  }

  /**
   * Wipe canvas and images on alternate buffer.
   */
  public wipeAlternate(): void {
    // remove all alternate tagged images
    const zero = [];
    for (const [id, spec] of this._images.entries()) {
      if (spec.bufferType === 'alternate') {
        spec.marker?.dispose();
        zero.push(id);
      }
    }
    for (const id of zero) {
      this._delImg(id);
    }
    // mark canvas to be wiped on next render
    this._needsFullClear = true;
    this._fullyCleared = false;
  }

  /**
   * Delete an image by its internal storage ID.
   * Used by protocols that support explicit deletion (e.g. Kitty a=d).
   */
  public deleteImage(id: number): void {
    const spec = this._images.get(id);
    if (spec) {
      spec.marker?.dispose();
      this._delImg(id);
    }
  }

  /** Images with a placed row on the active screen. */
  public getPlacedImagesOnScreen(): Set<number> {
    const buffer = this._terminal._core.buffer;
    const ids = new Set<number>();
    for (let y = 0; y < this._terminal.rows; ++y) {
      for (const placed of this._rowsOn(buffer.lines.get(buffer.ybase + y))) ids.add(placed.imageId);
    }
    return ids;
  }

  public get isAwaitingCells(): boolean {
    return this._awaitingCells.size > 0;
  }

  /** Viewport lines, then the live screen lines below a scrolled-up viewport if asked for. */
  public *getShownLines(withLiveScreen: boolean): IterableIterator<IBufferLine> {
    const { lines, ydisp, ybase } = this._terminal._core.buffer;
    const viewportEnd = ydisp + this._terminal.rows;
    const end = withLiveScreen ? ybase + this._terminal.rows : viewportEnd;
    for (let y = ydisp; y < end; ++y) {
      if (y === viewportEnd) y = Math.max(y, ybase);
      const line = lines.get(y);
      if (line) yield line;
    }
  }

  /** Stop waiting for images whose cells are on `line`. */
  public settleAwaitingCells(line: IBufferLine, cols: number): void {
    if (!this.isAwaitingCells) return;
    const shown = new Set<number>();
    this.onCollectVisibleImages?.(line, cols, shown);
    for (const id of shown) this._awaitingCells.delete(id);
  }

  /**
   * Images outside the viewport and live screen, oldest first, up to the first one still waiting for its cells:
   * the client is about to redraw then, so what shows now is no better to keep than plain age order.
   * Visible images stop waiting here too, since cells masked before the upload never reach settleAwaitingCells.
   */
  public getOffScreenImages(): Set<number> {
    const visible = this._getVisibleImages();
    const ids = new Set<number>();
    for (const id of this._images.keys()) {
      if (visible.has(id)) {
        this._awaitingCells.delete(id);
        continue;
      }
      if (this._awaitingCells.has(id)) break;
      ids.add(id);
    }
    return ids;
  }

  private _getVisibleImages(): Set<number> {
    const cols = this._terminal.cols;
    const ids = new Set<number>();
    for (const line of this.getShownLines(true)) {
      this.onCollectVisibleImages?.(line, cols, ids);
      for (const placed of this._rowsOn(line)) {
        if (placed.col < cols) ids.add(placed.imageId);
      }
      for (let x = 0; x < cols; ++x) {
        const payload = line.getExtended(x)?.payload;
        if (payload instanceof ImageTileInfo) ids.add(payload.imageId);
      }
    }
    return ids;
  }

  /** Drop placed rows from the screen rows `start` up to, not including, `end`. */
  public clearPlacedRows(start: number, end: number): void {
    const buffer = this._terminal._core.buffer;
    for (let y = start; y < end; ++y) {
      const line = buffer.lines.get(buffer.ybase + y);
      if (line) this._dropPlacedRows(line, () => true);
    }
    // An erased placement must not keep its image alive until the next upload.
    for (const [id, spec] of [...this._images]) {
      if (spec.tileCount < 1 && !spec.virtual) this.deleteImage(id);
    }
  }

  private _rowsOn(line: IBufferLine | undefined): IPlacedRow[] {
    return line && this._placedRows.get(line) || [];
  }

  private _dropPlacedRows(line: IBufferLine, drops: (placed: IPlacedRow) => boolean): void {
    const kept = this._rowsOn(line).filter(placed => {
      if (!drops(placed)) return true;
      const spec = this._images.get(placed.imageId);
      if (spec) spec.tileCount--;
      return false;
    });
    if (kept.length) {
      this._placedRows.set(line, kept);
    } else {
      this._placedRows.delete(line);
    }
  }

  // Replaces rows it covers and rows of deleted images, so repeated frames do not pile up.
  private _placeRow(line: IBufferLine, row: IPlacedRow, zIndex: number): void {
    this._dropPlacedRows(line, old => {
      const oldZIndex = old.imageId === row.imageId ? zIndex : this._images.get(old.imageId)?.zIndex;
      return oldZIndex === undefined
        || (oldZIndex === zIndex && old.col >= row.col && old.col + old.count <= row.col + row.count);
    });
    this._placedRows.set(line, [...this._rowsOn(line), row]);
  }

  // A full buffer reuses the line it trims off the top as its new last line, still keyed to its old
  // rows. An insert or trimStart also trims, but keeps the last line, so those must not drop rows.
  // Registered again per image, because clearing a buffer replaces its line list.
  private _watchRecycledLines(): void {
    const lines = this._terminal._core.buffer.lines;
    const bufferType = this._terminal.buffer.active.type;
    this._trimListeners.get(bufferType)?.dispose();
    const onInsert = lines.onInsert(({ amount }) => { this._insertTrims = lines.length + amount > lines.maxLength; });
    const onTrim = lines.onTrim(amount => {
      const recycled = !this._insertTrims && amount === 1 && lines.isFull;
      this._insertTrims = false;
      const line = recycled ? lines.get(lines.length - 1) : undefined;
      if (line) this._dropPlacedRows(line, () => true);
    });
    this._trimListeners.set(bufferType, { dispose: () => { onInsert.dispose(); onTrim.dispose(); } });
  }

  /** The image tile shown at a cell; the topmost placed row wins over tiles stored in cells. */
  private _tileAt(line: IBufferLine, x: number): ImageTileInfo | undefined {
    const payload = line.getExtended(x)?.payload;
    let tile = payload instanceof ImageTileInfo ? payload : undefined;
    let topZ = -Infinity;
    for (const placed of x < line.length ? this._rowsOn(line) : []) {
      const zIndex = this._images.get(placed.imageId)?.zIndex;
      if (zIndex === undefined || zIndex < topZ || x < placed.col || x >= placed.col + placed.count) continue;
      topZ = zIndex;
      tile = new ImageTileInfo(placed.imageId, placed.tileId + x - placed.col);
    }
    return tile;
  }

  public addUnplacedImage(img: HTMLCanvasElement | ImageBitmap, opts: IAddImageOpts): number {
    // never allow storage to exceed memory limit
    this._evictImages(img.width * img.height);

    let cellSize = this._renderer.cellSize;
    if (cellSize.width === -1 || cellSize.height === -1) {
      cellSize = CELL_SIZE_DEFAULT;
    }

    const imageId = ++this._lastId;
    this._images.set(imageId, {
      orig: img,
      origCellSize: cellSize,
      actual: img,
      actualCellSize: { ...cellSize },
      marker: undefined,
      tileCount: 0,
      virtual: true,
      bufferType: this._terminal.buffer.active.type,
      layer: opts.layer,
      zIndex: opts.zIndex
    });
    this._awaitingCells.add(imageId);
    this.onImageAdded?.();
    return imageId;
  }

  public getImageSpec(id: number): IImageSpec | undefined {
    return this._images.get(id);
  }

  /**
   * Method to add an image to the storage.
   * @param img - The image to add (canvas or bitmap).
   * @param opts - Options for addImage:
   *   - scrolling:  When true, cursor advances with the image.
   *                 When false, image is placed at ORIGIN and cursor does not move.
   *   - layer:      Which canvas layer to render on ('top' or 'bottom').
   *   - zIndex:     Z-index for image layering within the same layer.
   *   - cursorPos:  'vt340' for bottom-left, 'iip' for bottom.right.
   * @returns The internal image ID assigned to the stored image.
   */
  public addImage(img: HTMLCanvasElement | ImageBitmap, opts: IAddImageOpts): number {
    // never allow storage to exceed memory limit
    this._evictImages(img.width * img.height);

    // calc rows x cols needed to display the image
    let cellSize = this._renderer.cellSize;
    if (cellSize.width === -1 || cellSize.height === -1) {
      cellSize = CELL_SIZE_DEFAULT;
    }
    const cols = Math.ceil(img.width / cellSize.width);
    const rows = Math.ceil(img.height / cellSize.height);

    const imageId = ++this._lastId;

    const buffer = this._terminal._core.buffer;
    const termCols = this._terminal.cols;
    const termRows = this._terminal.rows;
    const originX = buffer.x;
    const originY = buffer.y;
    let offset = originX;
    let tileCount = 0;

    if (!opts.scrolling) {
      buffer.x = 0;
      buffer.y = 0;
      offset = 0;
    }

    this._terminal._core._inputHandler._dirtyRowTracker.markDirty(buffer.y);
    for (let row = 0; row < rows; ++row) {
      const line = buffer.lines.get(buffer.y + buffer.ybase)!;
      if (opts.outlivesText) {
        this._placeRow(line, { imageId, tileId: row * cols, col: offset, count: cols }, opts.zIndex);
        tileCount++;
      } else {
        for (let col = 0; col < cols; ++col) {
          if (offset + col >= termCols) break;
          this._writeToCell(line, offset + col, imageId, row * cols + col);
          tileCount++;
        }
      }
      if (opts.scrolling) {
        if (row < rows - 1) this._terminal._core._inputHandler.lineFeed();
      } else {
        if (++buffer.y >= termRows) break;
      }
      buffer.x = offset;
    }
    this._terminal._core._inputHandler._dirtyRowTracker.markDirty(buffer.y);

    // cursor positioning modes
    if (opts.scrolling) {
      if (opts.cursorPos === 'iip') {
        buffer.x = Math.min(offset + cols, termCols);
      } else {
        buffer.x = offset;
      }
    } else {
      buffer.x = originX;
      buffer.y = originY;
    }

    // deleted images with zero tile count
    const zero = [];
    for (const [id, spec] of this._images.entries()) {
      if (spec.tileCount < 1 && !spec.virtual) {
        spec.marker?.dispose();
        zero.push(id);
      }
    }
    for (const id of zero) {
      this._delImg(id);
    }

    // eviction marker:
    // delete the image when the marker gets disposed
    const endMarker = this._terminal.registerMarker(0);
    endMarker?.onDispose(() => {
      const spec = this._images.get(imageId);
      if (spec) {
        this._delImg(imageId);
      }
    });
    if (opts.outlivesText) this._watchRecycledLines();

    // since markers do not work on alternate for some reason,
    // we evict images here manually
    if (this._terminal.buffer.active.type === 'alternate') {
      this._evictOnAlternate();
    }

    // create storage entry
    const imgSpec: IImageSpec = {
      orig: img,
      origCellSize: cellSize,
      actual: img,
      actualCellSize: { ...cellSize },  // clone needed, since later modified
      marker: endMarker || undefined,
      tileCount,
      bufferType: this._terminal.buffer.active.type,
      layer: opts.layer,
      zIndex: opts.zIndex
    };

    // finally add the image
    this._images.set(imageId, imgSpec);
    this.onImageAdded?.();
    return imageId;
  }


  /**
   * Render method. Collects buffer information and triggers
   * canvas updates.
   */
  // TODO: Should we move this to the ImageRenderer?
  public render(range: { start: number, end: number }): void {
    // Determine which layers have images
    let hasTopImages = false;
    let hasBottomImages = false;
    for (const spec of this._images.values()) {
      if (spec.layer === 'bottom') {
        hasBottomImages = true;
      } else {
        hasTopImages = true;
      }
      if (hasTopImages && hasBottomImages) break;
    }

    // Lazily insert layers that are needed
    if (hasTopImages && !this._renderer.hasLayer('top')) {
      this._renderer.insertLayerToDom('top');
      if (!this._renderer.hasLayer('top')) return;
    }
    if (hasBottomImages && !this._renderer.hasLayer('bottom')) {
      this._renderer.insertLayerToDom('bottom');
    }

    // rescale if needed
    this._renderer.rescaleCanvas();

    // exit early if we dont have any images to test for
    if (!this._images.size) {
      if (!this._fullyCleared) {
        this._renderer.clearAll();
        this._fullyCleared = true;
        this._needsFullClear = false;
      }
      if (this._renderer.hasLayer('top')) {
        this._renderer.removeLayerFromDom('top');
      }
      if (this._renderer.hasLayer('bottom')) {
        this._renderer.removeLayerFromDom('bottom');
      }
      return;
    }

    // Remove layers no longer needed
    if (!hasTopImages && this._renderer.hasLayer('top')) {
      this._renderer.clearAll('top');
      this._renderer.removeLayerFromDom('top');
    }
    if (!hasBottomImages && this._renderer.hasLayer('bottom')) {
      this._renderer.clearAll('bottom');
      this._renderer.removeLayerFromDom('bottom');
    }

    // buffer switches force a full clear
    if (this._needsFullClear) {
      this._renderer.clearAll();
      this._fullyCleared = true;
      this._needsFullClear = false;
    }

    const { start, end } = range;
    const buffer = this._terminal._core.buffer;
    const cols = this._terminal._core.cols;

    // clear drawing area
    this._renderer.clearLines(start, end);

    // Collect draw calls so we can sort by z-index (lower z drawn first).
    const drawCalls: { imgSpec: IImageSpec, tileId: number, col: number, row: number, count: number }[] = [];
    const placeholderCalls: { col: number, row: number, count: number }[] = [];

    // walk all cells in viewport and collect tiles found
    for (let row = start; row <= end; ++row) {
      const line = buffer.lines.get(row + buffer.ydisp);
      if (!line) return;
      this.onRenderLine?.(line, row, cols);
      for (let col = 0; col < cols; ++col) {
        const e = line.getExtended(col)?.payload;
        if (e instanceof ImageTileInfo) {
          const imageId = e.imageId;
          if (imageId === undefined || imageId === -1) {
            continue;
          }
          const imgSpec = this._images.get(imageId);
          if (e.tileId !== -1) {
            const startTile = e.tileId;
            const startCol = col;
            let count = 1;
            /**
             * merge tiles to the right into a single draw call, if:
             * - not at end of line
             * - cell has same image id
             * - cell has consecutive tile id
             */
            while (++col < cols) {
              const nextE = line.getExtended(col)?.payload;
              if (!(nextE instanceof ImageTileInfo) || nextE.imageId !== imageId || nextE.tileId !== startTile + count) {
                break;
              }
              count++;
            }
            col--;
            if (imgSpec) {
              if (imgSpec.actual) {
                drawCalls.push({ imgSpec, tileId: startTile, col: startCol, row, count });
              }
            } else if (this._opts.showPlaceholder) {
              placeholderCalls.push({ col: startCol, row, count });
            }
            this._fullyCleared = false;
          }
        }
      }
      for (const { imageId, tileId, col, count } of this._rowsOn(line)) {
        const imgSpec = this._images.get(imageId);
        if (!imgSpec?.actual || col >= cols) continue;
        drawCalls.push({ imgSpec, tileId, col, row, count: Math.min(count, cols - col) });
        this._fullyCleared = false;
      }
    }

    // Sort by z-index so lower z draws first (higher z renders on top)
    drawCalls.sort((a, b) => a.imgSpec.zIndex - b.imgSpec.zIndex);

    // Draw placeholders first (lowest priority)
    for (const call of placeholderCalls) {
      this._renderer.drawPlaceholder(call.col, call.row, call.count);
    }

    // Draw images in z-index order
    for (const call of drawCalls) {
      this._renderer.draw(call.imgSpec, call.tileId, call.col, call.row, call.count);
    }
  }

  public viewportResize(metrics: { cols: number, rows: number }): void {
    // Reflow reports inserts without always trimming.
    this._insertTrims = false;
    // exit early if we have nothing in storage
    if (!this._images.size) {
      this._viewportMetrics = metrics;
      return;
    }

    // handle only viewport width enlargements, exit all other cases
    // TODO: needs patch for tile counter
    if (this._viewportMetrics.cols >= metrics.cols) {
      this._viewportMetrics = metrics;
      return;
    }

    // walk scrollbuffer at old col width to find all possible expansion matches
    const buffer = this._terminal._core.buffer;
    const rows = buffer.lines.length;
    const oldCol = this._viewportMetrics.cols - 1;
    for (let row = 0; row < rows; ++row) {
      const line = buffer.lines.get(row)!;
      const e = line.getExtended(oldCol)?.payload;
      if (e instanceof ImageTileInfo) {
        const imageId = e.imageId;
        if (imageId === undefined || imageId === -1) {
          continue;
        }
        const imgSpec = this._images.get(imageId);
        if (!imgSpec) {
          continue;
        }
        // found an image tile at oldCol, check if it qualifies for right exapansion
        const tilesPerRow = Math.ceil((imgSpec.actual?.width || 0) / imgSpec.actualCellSize.width);
        if ((e.tileId % tilesPerRow) + 1 >= tilesPerRow) {
          continue;
        }
        // Orca: reflow may have moved text from the next line into the new tiles.
        const end = Math.min(metrics.cols, tilesPerRow - (e.tileId % tilesPerRow) + oldCol);
        let hasData = false;
        for (let rightCol = oldCol + 1; rightCol < end; ++rightCol) {
          if (line.hasContent(rightCol)) {
            hasData = true;
            break;
          }
        }
        if (hasData) {
          continue;
        }
        // do right expansion on terminal buffer
        let lastTile = e.tileId;
        for (let expandCol = oldCol + 1; expandCol < end; ++expandCol) {
          this._writeToCell(line, expandCol, imageId, ++lastTile);
          imgSpec.tileCount++;
        }
      }
    }
    // store new viewport metrics
    this._viewportMetrics = metrics;
  }

  /**
   * Retrieve original canvas at buffer position.
   */
  public getImageAtBufferCell(x: number, y: number): HTMLCanvasElement | undefined {
    const tile = this._getImageTileAtBufferCell(x, y);
    return tile && this._toCanvas(this._images.get(tile.imageId)?.orig);
  }

  /**
   * Capture a live tile without retaining its raster or exposing storage IDs.
   * Read at the current cell position; replacement and eviction return undefined.
   */
  public captureImageAtBufferCell(x: number, y: number): IImageCellCapture | undefined {
    const buffer = this._terminal._core.buffer;
    const tile = this._getCaptureTile(x, y);
    if (!tile || !this._images.get(tile.imageId)?.orig) {
      return undefined;
    }
    const { imageId, tileId } = tile;
    const tileRow = 'tileRow' in tile ? tile.tileRow : undefined;
    const currentOriginal = (currentX: number, currentY: number): IImageSpec['orig'] | undefined => {
      if (this._terminal._core.buffer !== buffer) {
        return undefined;
      }
      const current = this._getCaptureTile(currentX, currentY);
      return current?.imageId === imageId && current.tileId === tileId
        && ('tileRow' in current ? current.tileRow : undefined) === tileRow
        ? this._images.get(imageId)?.orig
        : undefined;
    };
    return {
      hasImageAt: (currentX, currentY) => !!currentOriginal(currentX, currentY),
      readImageAt: (currentX, currentY) => this._toCanvas(currentOriginal(currentX, currentY))
    };
  }

  private _getCaptureTile(x: number, y: number): ImageTileInfo | IVirtualImageTile | undefined {
    const physical = this._getImageTileAtBufferCell(x, y);
    if (physical || !this.onResolveVirtualTile) return physical;
    const buffer = this._terminal._core.buffer;
    const cols = this._terminal.cols;
    if (!Number.isInteger(x) || x < 0 || x >= cols || !Number.isInteger(y) || y < 0 || y >= buffer.lines.length) {
      return undefined;
    }
    const line = buffer.lines.get(y);
    const tile = line && this.onResolveVirtualTile(line, x, y - buffer.ydisp, cols);
    if (!tile || this._images.get(tile.imageId)?.bufferType !== this._terminal.buffer.active.type) {
      return undefined;
    }
    return tile;
  }

  private _getImageTileAtBufferCell(x: number, y: number): ImageTileInfo | undefined {
    const buffer = this._terminal._core.buffer;
    if (!Number.isInteger(x) || x < 0 || x >= this._terminal.cols || !Number.isInteger(y) || y < 0 || y >= buffer.lines.length) {
      return undefined;
    }
    const line = buffer.lines.get(y);
    const tile = line && x < line.length ? this._tileAt(line, x) : undefined;
    return tile?.imageId && tile.imageId !== -1 ? tile : undefined;
  }

  private _toCanvas(orig: IImageSpec['orig'] | undefined): HTMLCanvasElement | undefined {
    if (window.ImageBitmap && orig instanceof ImageBitmap) {
      const canvas = ImageRenderer.createCanvas(window.document, orig.width, orig.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return undefined;
      }
      ctx.drawImage(orig, 0, 0, orig.width, orig.height);
      return canvas;
    }
    return orig as HTMLCanvasElement | undefined;
  }

  /**
   * Extract active single tile at buffer position.
   */
  public extractTileAtBufferCell(x: number, y: number): HTMLCanvasElement | undefined {
    const buffer = this._terminal._core.buffer;
    const line = buffer.lines.get(y);
    if (line) {
      const e = this._tileAt(line, x);
      if (e?.imageId && e.imageId !== -1 && e.tileId !== -1) {
        const spec = this._images.get(e.imageId);
        if (spec) {
          return this._renderer.extractTile(spec, e.tileId);
        }
      }
    }
  }

  // TODO: Do we need some blob offloading tricks here to avoid early eviction?
  // also see https://stackoverflow.com/questions/28307789/is-there-any-limitation-on-javascript-max-blob-size
  // Orca: off-screen images go first, then plain age order when that is not enough (#23547).
  private _evictImages(room: number): void {
    let current = this._getStoredPixels();
    if (current + room <= this._pixelLimit) return;
    for (const ids of [this.getOffScreenImages(), this._images.keys()]) {
      for (const id of ids) {
        if (current + room <= this._pixelLimit) return;
        const spec = this._images.get(id);
        if (!spec?.orig) continue;
        current -= spec.orig.width * spec.orig.height;
        if (spec.actual && spec.orig !== spec.actual) {
          current -= spec.actual.width * spec.actual.height;
        }
        this.deleteImage(id);
      }
    }
  }

  private _writeToCell(line: IBufferLine, x: number, imageId: number, tileId: number): void {
    const workCell = this._workCell;
    line.loadCell(x, workCell);
    if (this._workCell.hasExtendedAttrs()) {
      const old = workCell.extended.payload;
      if (old instanceof ImageTileInfo) {
        // found an old ExtendedAttrsImage, since we know that
        // they are always isolated instances (single cell usage),
        // we can re-use it and just update their id entries
        const oldSpec = this._images.get(old.imageId);
        if (oldSpec) {
          // early eviction for in-viewport overwrites
          oldSpec.tileCount--;
        }
        old.imageId = imageId;
        old.tileId = tileId;
        return;
      }
    }
    // fall-through: always create new ExtendedAttrs entry
    const extattr = workCell.extended.clone();
    extattr.payload = new ImageTileInfo(imageId, tileId);
    workCell.extended = extattr;
    workCell.updateExtended();
    line.setCell(x, workCell);
  }

  private _evictOnAlternate(): void {
    // nullify tile count of all images on alternate buffer
    for (const spec of this._images.values()) {
      if (spec.bufferType === 'alternate') {
        spec.tileCount = 0;
      }
    }
    // re-count tiles on whole buffer
    const buffer = this._terminal._core.buffer;
    for (let y = 0; y < this._terminal.rows; ++y) {
      const line = buffer.lines.get(y);
      if (!line) {
        continue;
      }
      for (const { imageId } of this._rowsOn(line)) {
        const spec = this._images.get(imageId);
        if (spec) spec.tileCount++;
      }
      for (let x = 0; x < this._terminal.cols; ++x) {
        const payload = line.getExtended(x)?.payload;
        if (payload instanceof ImageTileInfo) {
          const spec = this._images.get(payload.imageId);
          if (spec) {
            spec.tileCount++;
          }
        }
      }
    }
    // deleted images with zero tile count
    const zero = [];
    for (const [id, spec] of this._images.entries()) {
      if (spec.bufferType === 'alternate' && !spec.tileCount && !spec.virtual) {
        spec.marker?.dispose();
        zero.push(id);
      }
    }
    for (const id of zero) {
      this._delImg(id);
    }
  }
}
