/**
 * Copyright (c) 2022 The xterm.js authors. All rights reserved.
 * @license MIT
 */
import { IBufferService, IOscLinkService } from './Services';
import { IOscLinkData } from '../Types';
import { IMarker } from '../buffer/Types';

const MIN_ALT_LINKS = 256;

export class OscLinkService implements IOscLinkService {
  public serviceBrand: any;

  private _nextId = 1;
  private readonly _altLinks = new Set<IOscLinkEntry>();
  private _nextAltSweep = MIN_ALT_LINKS;

  /**
   * A map of the link key to link entry. This is used to add additional lines to links with ids.
   */
  private _entriesWithId: Map<string, IOscLinkEntry> = new Map();

  /**
   * A map of the link id to the link entry. The "link id" (number) which is the numberic
   * representation of a unique link should not be confused with "id" (string) which comes in with
   * `id=` in the OSC link's properties.
   */
  private _dataByLinkId: Map<number, IOscLinkEntry> = new Map();

  constructor(
    private readonly _bufferService: IBufferService
  ) {
  }

  public registerLink(data: IOscLinkData): number {
    const buffer = this._bufferService.buffer;

    const key = data.id === undefined ? undefined : `${data.id};;${data.uri}`;
    if (key !== undefined) {
      const match = this._entriesWithId.get(key);
      if (match) {
        this.addLineToLink(match.id, buffer.ybase + buffer.y);
        return match.id;
      }
    }

    const alt = buffer === this._bufferService.buffers.alt;
    if (alt) {
      const count = this._altLinks.size;
      if (count >= this._nextAltSweep) {
        this._discardOverwrittenLinks();
      } else if (this._nextAltSweep > MIN_ALT_LINKS && count * 4 < this._nextAltSweep) {
        this._nextAltSweep = Math.max(MIN_ALT_LINKS, count * 2);
      }
    }

    const marker = buffer.addMarker(buffer.ybase + buffer.y, true);
    const entry: IOscLinkEntry = { data, key, id: this._nextId++, lines: [marker] };
    marker.onDispose(() => this._removeMarkerFromLink(entry, marker));
    if (key !== undefined) {
      this._entriesWithId.set(key, entry);
    }
    if (alt) {
      this._altLinks.add(entry);
    }
    this._dataByLinkId.set(entry.id, entry);
    return entry.id;
  }

  public addLineToLink(linkId: number, y: number): void {
    const entry = this._dataByLinkId.get(linkId);
    if (!entry) {
      return;
    }
    if (entry.lines[entry.lines.length - 1]?.line !== y) {
      for (let i = 0; i < entry.lines.length - 1; i++) {
        if (entry.lines[i].line === y) {
          return;
        }
      }
      const marker = this._bufferService.buffer.addMarker(y, true);
      entry.lines.push(marker);
      marker.onDispose(() => this._removeMarkerFromLink(entry, marker));
    }
  }

  public getLinkData(linkId: number): IOscLinkData | undefined {
    return this._dataByLinkId.get(linkId)?.data;
  }

  // Orca: fullscreen redraws overwrite links without trimming lines. Alt markers die on buffer switch.
  private _discardOverwrittenLinks(): void {
    const { normal, alt } = this._bufferService.buffers;
    const live = new Set([normal.savedCurAttrData.extended.urlId, alt.savedCurAttrData.extended.urlId]);
    for (let row = 0; row < alt.lines.length; row++) {
      const line = alt.lines.get(row)!;
      if (line.mayHaveExtendedAttrs?.() === false) {
        continue;
      }
      for (let col = 0; col < line.length; col++) {
        const id = line.getExtended(col).urlId;
        if (id) {
          live.add(id);
        }
      }
    }
    this._nextAltSweep = this._altLinks.size * 2;
    for (const entry of Array.from(this._altLinks)) {
      if (!live.has(entry.id)) {
        // Disposing a marker removes it from the entry.
        for (let i = entry.lines.length - 1; i >= 0; i--) {
          entry.lines[i].dispose();
        }
      }
    }
    this._nextAltSweep = Math.max(MIN_ALT_LINKS, this._altLinks.size * 2);
  }

  private _removeMarkerFromLink(entry: IOscLinkEntry, marker: IMarker): void {
    const index = entry.lines.indexOf(marker);
    if (index === -1) {
      return;
    }
    entry.lines.splice(index, 1);
    if (entry.lines.length === 0) {
      if (entry.key !== undefined) {
        this._entriesWithId.delete(entry.key);
      }
      this._altLinks.delete(entry);
      this._dataByLinkId.delete(entry.id);
    }
  }
}

interface IOscLinkEntry {
  data: IOscLinkData;
  key: string | undefined;
  id: number;
  lines: IMarker[];
}
