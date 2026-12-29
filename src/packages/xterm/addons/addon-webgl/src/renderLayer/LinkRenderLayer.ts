/**
 * Copyright (c) 2017 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { is256Color } from '../CharAtlasUtils';
import { INVERTED_DEFAULT_COLOR } from 'browser/renderer/shared/Constants';
import { IRenderDimensions } from 'browser/renderer/shared/Types';
import { ICoreBrowserService, IThemeService } from 'browser/services/Services';
import { ILinkifier2, ILinkifierEvent, ITerminal } from 'browser/Types';
import { IOptionsService } from 'common/services/Services';
import { Terminal } from '@xterm/xterm';
import { bidiRowInViewport } from '../BidiMouse';
import { BaseRenderLayer } from './BaseRenderLayer';

export class LinkRenderLayer extends BaseRenderLayer {
  private readonly _core: ITerminal;
  private _dimensions: IRenderDimensions | undefined;
  private _state: ILinkifierEvent | undefined;

  constructor(
    container: HTMLElement,
    zIndex: number,
    terminal: Terminal,
    linkifier2: ILinkifier2,
    coreBrowserService: ICoreBrowserService,
    optionsService: IOptionsService,
    themeService: IThemeService
  ) {
    super(terminal, container, 'link', zIndex, true, coreBrowserService, optionsService, themeService);
    this._core = (terminal as any)._core;

    this._register(linkifier2.onShowLinkUnderline(e => this._handleShowLinkUnderline(e)));
    this._register(linkifier2.onHideLinkUnderline(e => this._handleHideLinkUnderline(e)));
  }

  public resize(terminal: Terminal, dim: IRenderDimensions): void {
    super.resize(terminal, dim);
    const canvas = this._ctx.canvas;
    const { device, css } = dim;
    // Fitting to the width preserves vertical scale only when rounding affects both axes equally.
    if (device.canvas.width * css.canvas.height === device.canvas.height * css.canvas.width && device.canvas.height > 0) {
      this._dimensions = dim;
      canvas.height = Math.min(device.canvas.height, 2 * device.cell.height);
      canvas.style.objectFit = 'contain';
    } else {
      this._dimensions = undefined;
      canvas.style.objectFit = '';
    }
    canvas.style.objectPosition = '';
    // Resizing the canvas discards the contents of the canvas so clear state
    this._state = undefined;
  }

  public reset(terminal: Terminal): void {
    this._clearCurrentLink();
  }

  private _clearCurrentLink(): void {
    if (this._state) {
      this._clearCells(this._state.x1, this._state.y1, this._state.cols - this._state.x1, 1);
      const middleRowCount = this._state.y2 - this._state.y1 - 1;
      if (middleRowCount > 0) {
        this._clearCells(0, this._state.y1 + 1, this._state.cols, middleRowCount);
      }
      this._clearCells(0, this._state.y2, this._state.x2, 1);
      for (const { y, x1, x2 } of this._state.siblings ?? []) {
        this._clearCells(x1, y, x2 - x1, 1);
      }
      this._state = undefined;
    }
  }

  private _positionUnderline(e: ILinkifierEvent): void {
    if (!this._dimensions) {
      return;
    }
    const { device, css } = this._dimensions;
    const canvas = this._ctx.canvas;
    const bounds = canvas.getBoundingClientRect();
    const siblingRows = e.siblings?.map(({ y }) => y) ?? [];
    const y1 = Math.min(e.y1, ...siblingRows);
    const y2 = Math.max(e.y2, ...siblingRows);
    // Scaled screens need the full texture for identical edge filtering.
    const unscaled = bounds.width === css.canvas.width && bounds.height === css.canvas.height;
    const height = unscaled ? Math.min(device.canvas.height, (y2 - y1 + 1) * device.cell.height) : device.canvas.height;
    // Grow only for longer wraps, so moving between links reuses the backing.
    if (height > canvas.height) {
      canvas.height = height;
    }
    // The full CSS box remains the hit target even when only a few rows have pixels.
    const top = Math.min(Math.max(0, y1 * device.cell.height), device.canvas.height - canvas.height);
    canvas.style.objectPosition = `0 ${top * css.canvas.height / device.canvas.height}px`;
    this._ctx.setTransform(1, 0, 0, 1, 0, -top);
  }

  private _handleShowLinkUnderline(e: ILinkifierEvent): void {
    e = this._toScreenColumns(e);
    this._positionUnderline(e);
    if (e.fg === INVERTED_DEFAULT_COLOR) {
      this._ctx.fillStyle = this._themeService.colors.background.css;
    } else if (e.fg !== undefined && is256Color(e.fg)) {
      // 256 color support
      this._ctx.fillStyle = this._themeService.colors.ansi[e.fg!].css;
    } else {
      this._ctx.fillStyle = this._themeService.colors.foreground.css;
    }

    if (e.y1 === e.y2) {
      // Single line link
      this._fillBottomLineAtCells(e.x1, e.y1, e.x2 - e.x1);
    } else {
      // Multi-line link
      this._fillBottomLineAtCells(e.x1, e.y1, e.cols - e.x1);
      for (let y = e.y1 + 1; y < e.y2; y++) {
        this._fillBottomLineAtCells(0, y, e.cols);
      }
      this._fillBottomLineAtCells(0, e.y2, e.x2);
    }
    for (const { y, x1, x2 } of e.siblings ?? []) {
      this._fillBottomLineAtCells(x1, y, x2 - x1);
    }
    this._state = e;
  }

  /** In a right-to-left row one link can cover several separate groups of cells. */
  private _toScreenColumns(e: ILinkifierEvent): ILinkifierEvent {
    const spans: { y: number, x1: number, x2: number }[] = [];
    let hasBidi = false;
    const addRow = (y: number, x1: number, x2: number): void => {
      const bidi = bidiRowInViewport(this._core, y, e.cols);
      if (!bidi) {
        spans.push({ y, x1, x2 });
        return;
      }
      hasBidi = true;
      for (let x = 0; x < e.cols; x++) {
        const start = x;
        while (x < e.cols && bidi.toLogical[x] >= x1 && bidi.toLogical[x] < x2) {
          x++;
        }
        if (x > start) {
          spans.push({ y, x1: start, x2: x });
        }
      }
    };
    for (let y = e.y1; y <= e.y2; y++) {
      addRow(y, y === e.y1 ? e.x1 : 0, y === e.y2 ? e.x2 : e.cols);
    }
    for (const { y, x1, x2 } of e.siblings ?? []) {
      addRow(y, x1, x2);
    }
    const [first, ...siblings] = spans;
    return hasBidi && first ? { ...e, x1: first.x1, x2: first.x2, y1: first.y, y2: first.y, siblings } : e;
  }

  private _handleHideLinkUnderline(e: ILinkifierEvent): void {
    this._clearCurrentLink();
  }
}
