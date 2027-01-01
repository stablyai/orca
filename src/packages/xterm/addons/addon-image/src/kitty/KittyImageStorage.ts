/**
 * Copyright (c) 2026 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import type { IBufferLine } from 'common/buffer/Types';
import { IDisposable } from '@xterm/xterm';
import { CellData } from 'common/buffer/CellData';
import { FgFlags } from 'common/buffer/Constants';
import { ImageRenderer } from '../ImageRenderer';
import { ImageStorage, type IVirtualImageTile } from '../ImageStorage';
import { Attributes, ITerminalExt, ImageLayer, IAddImageOpts } from '../Types';
import { decodePlaceholderLocation, IKittyImageData, IPlaceholderLocation, IVirtualPlacement, PLACEHOLDER_CHAR } from './KittyGraphicsTypes';

interface IPlaceholderCell {
  imageId: number;
  placementId: number;
  location: IPlaceholderLocation;
}

// Orca: the alternate screen must never touch the main screen's placements.
interface IScreenPlacements {
  // kitty image id -> storage id -> kitty placement id (0 when the client gave none)
  physical: Map<number, Map<number, number>>;
  virtual: Map<number, Map<number, IVirtualPlacement>>;
}

// Kitty-specific image storage controller.
//
// Wraps shared ImageStorage with kitty protocol semantics:
// - tracks transmitted image payloads by kitty image id
// - tracks kitty image id -> shared ImageStorage id mapping for displayed images
// - tracks virtual placements that U+10EEEE cells display
// - Orca: keeps placements per screen, as kitty does
// - mirrors shared-storage evictions into kitty maps
// - applies protocol-level undisplayed-image eviction policy
export class KittyImageStorage implements IDisposable {
  private static readonly _maxStoredImages = 256;

  private _nextImageId = 1;
  private readonly _images: Map<number, IKittyImageData> = new Map();
  // Orca: per screen; the storage id maps remember the screen, because an eviction can hit either.
  private readonly _screens: Record<'normal' | 'alternate', IScreenPlacements> = {
    normal: { physical: new Map(), virtual: new Map() },
    alternate: { physical: new Map(), virtual: new Map() }
  };
  private readonly _storageIdToKittyId = new Map<number, { kittyId: number, screen: IScreenPlacements }>();
  private readonly _virtualStorageIds = new Map<number, { kittyId: number, placementId: number, screen: IScreenPlacements }>();

  private readonly _previousOnImageDeleted: ((storageId: number) => void) | undefined;
  private readonly _wrappedOnImageDeleted: (storageId: number) => void;
  private readonly _handleStorageImageDeleted = (storageId: number): void => {
    const virtual = this._virtualStorageIds.get(storageId);
    if (virtual) {
      this._virtualStorageIds.delete(storageId);
      const placements = virtual.screen.virtual.get(virtual.kittyId);
      placements?.delete(virtual.placementId);
      if (!placements?.size) virtual.screen.virtual.delete(virtual.kittyId);
    }
    const physical = this._storageIdToKittyId.get(storageId);
    if (physical) {
      this._storageIdToKittyId.delete(storageId);
      const placements = physical.screen.physical.get(physical.kittyId);
      placements?.delete(storageId);
      if (!placements?.size) physical.screen.physical.delete(physical.kittyId);
    }
  };

  private get _screen(): IScreenPlacements {
    return this._screens[this._terminal.buffer.active.type];
  }

  constructor(
    private readonly _storage: ImageStorage,
    private readonly _renderer: ImageRenderer,
    private readonly _terminal: ITerminalExt
  ) {
    this._previousOnImageDeleted = this._storage.onImageDeleted;
    this._wrappedOnImageDeleted = (storageId: number) => {
      this._previousOnImageDeleted?.(storageId);
      this._handleStorageImageDeleted(storageId);
    };
    this._storage.onImageDeleted = this._wrappedOnImageDeleted;
    this._storage.onRenderLine = this._renderPlaceholderLine;
    this._storage.onResolveVirtualTile = this._resolveVirtualTile;
    this._storage.onCollectVisibleImages = this._collectVisiblePlaceholders;
  }

  // Reserved placeholder text stays in the buffer but never draws as a glyph.
  public hidePlaceholderGlyphs(terminal: ITerminalExt): void {
    let cell: CellData | undefined;
    // Awaited cells are printed on the live screen, which a scrolled-up viewport does not show.
    for (const line of this._storage.getShownLines(this._storage.isAwaitingCells)) {
      let hasNewCells = false;
      for (let col = 0; col < terminal.cols; ++col) {
        if (line.getFg(col) & FgFlags.INVISIBLE) continue;
        if (line.getCodePoint(col) !== PLACEHOLDER_CHAR
          && (!line.isCombined(col) || line.getString(col).codePointAt(0) !== PLACEHOLDER_CHAR)) continue;
        cell ??= new CellData();
        hasNewCells = true;
        line.loadCell(col, cell);
        cell.fg |= FgFlags.INVISIBLE;
        line.setCell(col, cell);
      }
      if (hasNewCells) this._storage.settleAwaitingCells(line, terminal.cols);
    }
  }

  public reset(): void {
    this._nextImageId = 1;
    this.releaseBitmaps();
    this._images.clear();
    for (const screen of Object.values(this._screens)) {
      screen.physical.clear();
      screen.virtual.clear();
    }
    this._storageIdToKittyId.clear();
    this._virtualStorageIds.clear();
  }

  public dispose(): void {
    this.reset();
    if (this._storage.onImageDeleted === this._wrappedOnImageDeleted) {
      this._storage.onImageDeleted = this._previousOnImageDeleted;
    }
    if (this._storage.onRenderLine === this._renderPlaceholderLine) {
      this._storage.onRenderLine = undefined;
    }
    if (this._storage.onResolveVirtualTile === this._resolveVirtualTile) {
      this._storage.onResolveVirtualTile = undefined;
    }
    if (this._storage.onCollectVisibleImages === this._collectVisiblePlaceholders) {
      this._storage.onCollectVisibleImages = undefined;
    }
  }

  public storeImage(id: number | undefined, imageData: Omit<IKittyImageData, 'id'>, retainVirtual = false): number {
    const imageId = id ?? this._nextImageId++;

    if (!retainVirtual) this._deleteVirtualPlacements(imageId);
    this._deletePhysicalPlacements(imageId);

    if (!this._images.has(imageId) && this._images.size >= KittyImageStorage._maxStoredImages) {
      this._evictUndisplayedImages();
    }

    // Encoded images awaiting placement are outside ImageStorage's pixel budget.
    // Unplaced payloads are evicted first so a new upload cannot erase a visible
    // image while abandoned blobs still hold budget; placed ones go only when
    // that is not enough, starting with getOffScreenImages, because the byte
    // cap is a hard bound. The new image is always stored, so an oversized one
    // overshoots by at most one payload (itself bounded by kittySizeLimit) rather
    // than being dropped after an OK ack.
    const byteLimit = this._storage.getLimit() * 1000000;
    this._forgetImage(imageId);
    let retainedBytes = 0;
    for (const image of this._images.values()) retainedBytes += image.data.size;
    if (retainedBytes + imageData.data.size > byteLimit) {
      const offScreen = this._storage.getOffScreenImages();
      const evictionRank = (kittyId: number): number => {
        if (!this._isPlaced(kittyId)) return 0;
        return this._storageIdsOf(kittyId).every(id => offScreen.has(id)) ? 1 : 2;
      };
      for (const rank of [0, 1, 2]) {
        for (const [oldestId, image] of this._images) {
          if (retainedBytes + imageData.data.size <= byteLimit) break;
          if (evictionRank(oldestId) !== rank) continue;
          retainedBytes -= image.data.size;
          // Orca: eviction covers both screens; deleteById only the active one.
          for (const storageId of this._storageIdsOf(oldestId)) this._storage.deleteImage(storageId);
          this._forgetImage(oldestId);
        }
      }
    }

    this._images.set(imageId, {
      ...imageData,
      id: imageId
    });
    return imageId;
  }

  public addImage(kittyId: number, image: HTMLCanvasElement | ImageBitmap, layer: ImageLayer, zIndex: number, placementId: number): void {
    // Per spec: a nonzero placement id moves that placement, without one each command adds another.
    if (placementId) this._deletePhysicalPlacements(kittyId, placementId);
    const opts: IAddImageOpts = { scrolling: true, layer, zIndex, cursorPos: 'iip', outlivesText: true };
    const storageId = this._storage.addImage(image, opts);
    const screen = this._screen;
    let placements = screen.physical.get(kittyId);
    if (!placements) {
      placements = new Map();
      screen.physical.set(kittyId, placements);
    }
    placements.set(storageId, placementId);
    this._storageIdToKittyId.set(storageId, { kittyId, screen });
  }

  // Without a placement id, or with 0, every placement of the image goes.
  private _deletePhysicalPlacements(kittyId: number, placementId = 0): void {
    for (const [storageId, id] of [...this._screen.physical.get(kittyId) ?? []]) {
      if (!placementId || id === placementId) this._storage.deleteImage(storageId);
    }
  }

  private _forgetImage(kittyId: number): void {
    const image = this._images.get(kittyId);
    if (image) this._releaseBitmap(image);
    this._images.delete(kittyId);
  }

  /** Orca: keep a decoded image for its next placements. Older ones go once all of them exceed the storage limit. */
  public keepBitmap(image: IKittyImageData, bitmap: ImageBitmap): void {
    image.bitmap = bitmap;
    let room = this._storage.getLimit() * 1000000 - bitmap.width * bitmap.height * 4;
    for (const other of [...this._images.values()].reverse()) {
      if (other === image || !other.bitmap) continue;
      room -= other.bitmap.width * other.bitmap.height * 4;
      if (room < 0) this._releaseBitmap(other);
    }
  }

  /** Placements hold their own pixels, so this only costs a new decode for the next one. */
  public releaseBitmaps(): void {
    for (const image of this._images.values()) this._releaseBitmap(image);
  }

  private _releaseBitmap(image: IKittyImageData): void {
    image.bitmap?.close();
    image.bitmap = undefined;
  }

  public getImage(kittyId: number): IKittyImageData | undefined {
    return this._images.get(kittyId);
  }

  // Fit prototypes at render time so each placement holds only the source pixels.
  public addVirtualPlacement(kittyId: number, placementId: number, image: HTMLCanvasElement | ImageBitmap, cols: number, rows: number): void {
    const screen = this._screen;
    const previous = screen.virtual.get(kittyId)?.get(placementId);
    if (image.width * image.height * 4 > this._storage.getLimit() * 1000000) throw new Error('virtual image exceeds storage limit');
    if (!previous && this._virtualStorageIds.size >= KittyImageStorage._maxStoredImages) throw new Error('virtual placement limit exceeded');
    if (previous) this._storage.deleteImage(previous.storageId);
    const storageId = this._storage.addUnplacedImage(image, { scrolling: false, layer: 'top', zIndex: 0, cursorPos: 'iip' });
    let placements = screen.virtual.get(kittyId);
    if (!placements) {
      placements = new Map();
      screen.virtual.set(kittyId, placements);
    }
    placements.set(placementId, { placementId, storageId, cols, rows });
    this._virtualStorageIds.set(storageId, { kittyId, placementId, screen });
    this._renderer.refreshAll();
  }

  private _virtualPlacementFor(kittyId: number, placementId: number): IVirtualPlacement | undefined {
    const placements = this._screen.virtual.get(kittyId);
    return placementId === 0 ? placements?.values().next().value : placements?.get(placementId);
  }

  public discardVirtualPlacements(kittyId: number, keepPlacementId?: number): void {
    this._deleteVirtualPlacements(kittyId, undefined, keepPlacementId);
  }

  private _deleteVirtualPlacements(kittyId: number, placementId?: number, keepPlacementId?: number): void {
    const placements = this._screen.virtual.get(kittyId);
    if (!placements) return;
    for (const placement of [...placements.values()]) {
      if ((placementId === undefined || placementId === placement.placementId) && placement.placementId !== keepPlacementId) {
        this._storage.deleteImage(placement.storageId);
      }
    }
  }

  public deletePlacementsById(kittyId: number, placementId?: number): void {
    this._deleteVirtualPlacements(kittyId, placementId);
    this._deletePhysicalPlacements(kittyId, placementId);
  }

  public deleteById(kittyId: number, placementId?: number): void {
    this.deletePlacementsById(kittyId, placementId);
    if (!this._isPlaced(kittyId)) {
      this._forgetImage(kittyId);
    }
  }

  private _isPlaced(kittyId: number): boolean {
    return Object.values(this._screens).some(screen => screen.virtual.has(kittyId) || screen.physical.has(kittyId));
  }

  private _storageIdsOf(kittyId: number): number[] {
    return Object.values(this._screens).flatMap(({ virtual, physical }) => [
      ...[...virtual.get(kittyId)?.values() ?? []].map(({ storageId }) => storageId),
      ...physical.get(kittyId)?.keys() ?? []
    ]);
  }

  /** Placements in scrollback stay. */
  public deletePlacementsOnScreen(): void {
    for (const storageId of this._storage.getPlacedImagesOnScreen()) this._storage.deleteImage(storageId);
  }

  public deleteUnplacedImages(): void {
    for (const kittyId of [...this._images.keys()]) {
      if (!this._isPlaced(kittyId)) this._forgetImage(kittyId);
    }
  }

  public get images(): ReadonlyMap<number, IKittyImageData> {
    return this._images;
  }

  public get lastImageId(): number {
    return this._nextImageId - 1;
  }

  private _evictUndisplayedImages(): void {
    for (const [kittyId] of this._images) {
      if (this._images.size <= KittyImageStorage._maxStoredImages / 2) {
        break;
      }
      if (!this._isPlaced(kittyId)) {
        this._forgetImage(kittyId);
      }
    }
  }

  private readonly _renderPlaceholderLine = (line: IBufferLine, row: number, cols: number): void => {
    this._visitPlaceholderRuns(line, cols, (cell, col, count) => {
      const run = this._resolvePlaceholderRun(cell, count);
      if (run) {
        const { spec, placement, gridRow, gridCol, tiles } = run;
        this._renderer.drawCellImage(spec, placement.cols, placement.rows, gridRow, gridCol, tiles, col, row);
      }
      return false;
    });
  };

  private readonly _resolveVirtualTile = (line: IBufferLine, col: number, row: number, cols: number): IVirtualImageTile | undefined => {
    // Physical tiles take precedence; only inspect Unicode placeholders on the capture path.
    if (!this._placeholderCell(line, col)) return undefined;
    let tile: IVirtualImageTile | undefined;
    this._visitPlaceholderRuns(line, cols, (cell, startCol, count) => {
      const offset = col - startCol;
      if (offset < 0 || offset >= count) return false;
      const run = this._resolvePlaceholderRun(cell, count);
      if (run && offset < run.tiles) {
        const { spec, placement, gridRow } = run;
        const gridCol = run.gridCol + offset;
        if (this._renderer.canDrawCellImage(spec, placement.cols, placement.rows, gridRow, gridCol, col, row)) {
          tile = { imageId: placement.storageId, tileId: gridCol, tileRow: gridRow };
        }
      }
      return true;
    });
    return tile;
  };

  private readonly _collectVisiblePlaceholders = (line: IBufferLine, cols: number, ids: Set<number>): void => {
    this._visitPlaceholderRuns(line, cols, cell => {
      const placement = this._placementForRun(cell);
      if (placement) ids.add(placement.storageId);
    });
  };

  // Omitted diacritics inherit only from a consecutive matching placeholder.
  private _visitPlaceholderRuns(line: IBufferLine, cols: number, visit: (cell: IPlaceholderCell, col: number, count: number) => boolean | void): void {
    if (this._screen.virtual.size === 0) {
      return;
    }
    let runLength = 0;
    let previous: IPlaceholderCell | undefined;
    for (let col = 0; col <= cols; ++col) {
      const cell = col < cols ? this._placeholderCell(line, col) : undefined;
      if (runLength > 0 && cell !== undefined && previous !== undefined
        && cell.imageId === previous.imageId
        && cell.placementId === previous.placementId
        && (cell.location.row === 0 || cell.location.row === previous.location.row)
        && (cell.location.column === 0 || cell.location.column === previous.location.column + 1)
        && (cell.location.highByte === 0 || cell.location.highByte === previous.location.highByte)) {
        runLength++;
        cell.location.row = Math.max(previous.location.row, 1);
        cell.location.column = previous.location.column + 1;
        cell.location.highByte = Math.max(previous.location.highByte, 1);
      } else {
        if (runLength > 0 && previous !== undefined && visit(previous, col - runLength, runLength) === true) {
          return;
        }
        runLength = 0;
        if (cell !== undefined) {
          runLength = 1;
          if (!cell.location.row) cell.location.row = 1;
          if (!cell.location.column) cell.location.column = 1;
          if (!cell.location.highByte) cell.location.highByte = 1;
        }
      }
      previous = cell ?? previous;
    }
  }

  private _placeholderCell(line: IBufferLine, col: number): IPlaceholderCell | undefined {
    if (!line.isCombined(col) && line.getCodePoint(col) !== PLACEHOLDER_CHAR) {
      return undefined;
    }
    const chars = line.getString(col);
    if (chars.codePointAt(0) !== PLACEHOLDER_CHAR) {
      return undefined;
    }

    const fg = line.getFg(col);
    const fgMode = fg & Attributes.CM_MASK;
    const imageId = fgMode === Attributes.CM_RGB
      ? fg & Attributes.RGB_MASK
      : fgMode === 0 ? 0 : fg & Attributes.PCOLOR_MASK;
    if (fgMode === 0) {
      return undefined;
    }

    // Placement IDs use underline color without an underline style.
    let placementId = 0;
    const underlineColor = line.getExtended(col)?.underlineColor ?? 0;
    if (underlineColor > 0) {
      const underlineMode = underlineColor & Attributes.CM_MASK;
      placementId = underlineMode === Attributes.CM_RGB
        ? underlineColor & Attributes.RGB_MASK
        : underlineMode === 0 ? 0 : underlineColor & Attributes.PCOLOR_MASK;
    }

    const location = decodePlaceholderLocation(chars);
    if (location.row < 0 || location.column < 0 || location.highByte < 0 || location.highByte > 256) return undefined;
    return { imageId, placementId, location };
  }

  private _placementForRun(cell: IPlaceholderCell): IVirtualPlacement | undefined {
    const imageId = (cell.imageId | ((cell.location.highByte - 1) << 24)) >>> 0;
    return this._virtualPlacementFor(imageId, cell.placementId);
  }

  private _resolvePlaceholderRun(cell: IPlaceholderCell, count: number) {
    const placement = this._placementForRun(cell);
    const spec = placement && this._storage.getImageSpec(placement.storageId);
    // `column` is 1-based and holds the last cell of the run.
    const gridRow = cell.location.row - 1;
    const gridCol = cell.location.column - count;
    if (!placement || !spec || gridRow < 0 || gridRow >= placement.rows || gridCol < 0) {
      return;
    }
    // Cells past the placement's box show nothing.
    const tiles = Math.min(count, placement.cols - gridCol);
    if (tiles <= 0) {
      return;
    }
    return { spec, placement, gridRow, gridCol, tiles };
  }
}
