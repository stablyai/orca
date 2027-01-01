/**
 * Copyright (c) 2017 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { is256Color } from '../CharAtlasUtils';
import { INVERTED_DEFAULT_COLOR } from 'browser/renderer/shared/Constants';
import { IRenderDimensions } from 'browser/renderer/shared/Types';
import { ICoreBrowserService, IThemeService } from 'browser/services/Services';
import { ILinkifier2, ILinkifierEvent } from 'browser/Types';
import { IOptionsService } from 'common/services/Services';
import { Terminal } from '@xterm/xterm';
import { BaseRenderLayer } from './BaseRenderLayer';

export class LinkRenderLayer extends BaseRenderLayer {
  private _dimensions: IRenderDimensions | undefined;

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
    // Detaching a pressed canvas would swallow its click and auxclick.
    this._ctx.canvas.style.pointerEvents = 'none';
    this._releaseBacking();

    this._register(linkifier2.onShowLinkUnderline(e => this._handleShowLinkUnderline(e)));
    this._register(linkifier2.onHideLinkUnderline(e => this._handleHideLinkUnderline(e)));
  }

  public resize(_terminal: Terminal, dim: IRenderDimensions): void {
    this._updateDimensions(dim);
    this._dimensions = dim;
    this._releaseBacking();
  }

  public reset(_terminal: Terminal): void {
    this._releaseBacking();
  }

  private _releaseBacking(): void {
    const canvas = this._ctx.canvas;
    if (canvas.width !== 0) {
      canvas.width = 0;
    }
    if (canvas.height !== 0) {
      canvas.height = 0;
    }
    canvas.style.width = '0px';
    canvas.style.top = '0px';
    canvas.style.height = '0px';
    canvas.remove();
  }

  private _positionUnderline(e: ILinkifierEvent): boolean {
    if (!this._dimensions) {
      return false;
    }
    const { device, css } = this._dimensions;
    if (device.canvas.width <= 0 || device.canvas.height <= 0 || device.cell.height <= 0) {
      this._releaseBacking();
      return false;
    }
    const siblingRows = e.siblings?.map(({ y }) => y) ?? [];
    const y1 = Math.min(e.y1, e.y2, ...siblingRows);
    const y2 = Math.max(e.y1, e.y2, ...siblingRows);
    const top = Math.min(Math.max(0, y1 * device.cell.height), device.canvas.height);
    const bottom = Math.min(device.canvas.height, Math.max(top, (y2 + 1) * device.cell.height));
    const height = bottom - top;
    if (height <= 0) {
      this._releaseBacking();
      return false;
    }
    const canvas = this._ctx.canvas;
    if (canvas.width !== device.canvas.width || canvas.height !== height) {
      canvas.width = device.canvas.width;
      canvas.height = height;
    } else {
      this._ctx.setTransform(1, 0, 0, 1, 0, 0);
      this._ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    canvas.style.width = `${css.canvas.width}px`;
    canvas.style.top = `${top * css.canvas.height / device.canvas.height}px`;
    canvas.style.height = `${height * css.canvas.height / device.canvas.height}px`;
    if (canvas.parentElement !== this._container) {
      this._container.appendChild(canvas);
    }
    this._ctx.setTransform(1, 0, 0, 1, 0, -top);
    return true;
  }

  private _handleShowLinkUnderline(e: ILinkifierEvent): void {
    if (!this._positionUnderline(e)) {
      return;
    }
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
  }

  private _handleHideLinkUnderline(_e: ILinkifierEvent): void {
    this._releaseBacking();
  }
}
