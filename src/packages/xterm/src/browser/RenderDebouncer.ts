/**
 * Copyright (c) 2018 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { IRenderDebouncerWithCallback } from './Types';
import { ICoreBrowserService } from './services/Services';

/**
 * Debounces calls to render terminal rows using animation frames.
 */
export class RenderDebouncer implements IRenderDebouncerWithCallback {
  private _rowStart: number | undefined;
  private _rowEnd: number | undefined;
  private _rowCount: number | undefined;
  private _animationFrame: number | undefined;
  private _refreshCallbacks: FrameRequestCallback[] = [];
  private _isFlushed: boolean = false;

  constructor(
    private _renderCallback: (start: number, end: number) => void,
    private readonly _coreBrowserService: ICoreBrowserService
  ) {
  }

  public dispose(): void {
    if (this._animationFrame !== undefined) {
      this._coreBrowserService.window.cancelAnimationFrame(this._animationFrame);
      this._animationFrame = undefined;
    }
  }

  public addRefreshCallback(callback: FrameRequestCallback): number {
    this._refreshCallbacks.push(callback);
    this._animationFrame ??= this._coreBrowserService.window.requestAnimationFrame(() => this._innerRefresh());
    return this._animationFrame;
  }

  public refresh(rowStart: number | undefined, rowEnd: number | undefined, rowCount: number): void {
    this._rowCount = rowCount;
    // Get the min/max row start/end for the arg values
    rowStart = rowStart ?? 0;
    rowEnd = rowEnd ?? this._rowCount - 1;
    // Set the properties to the updated values
    this._rowStart = this._rowStart !== undefined ? Math.min(this._rowStart, rowStart) : rowStart;
    this._rowEnd = this._rowEnd !== undefined ? Math.max(this._rowEnd, rowEnd) : rowEnd;

    if (this._animationFrame !== undefined) {
      return;
    }

    this._animationFrame = this._coreBrowserService.window.requestAnimationFrame(() => this._innerRefresh());
  }

  /**
   * Orca: renders all rows now if a refresh is queued, at most once per animation frame. The queued
   * frame still runs to pick up later refreshes and allow the next flush.
   */
  public flush(): void {
    if (this._isFlushed || this._animationFrame === undefined || this._rowStart === undefined || this._rowCount === undefined) {
      return;
    }
    this._isFlushed = true;
    this._rowStart = undefined;
    this._rowEnd = undefined;
    try {
      this._renderCallback(0, this._rowCount - 1);
    } catch (e) {
      // Keep the rows queued so that the pending animation frame retries them
      this._rowStart = 0;
      this._rowEnd = this._rowCount - 1;
      throw e;
    }
  }

  private _innerRefresh(): void {
    this._animationFrame = undefined;
    this._isFlushed = false;

    // Make sure values are set
    if (this._rowStart === undefined || this._rowEnd === undefined || this._rowCount === undefined) {
      this._runRefreshCallbacks();
      return;
    }

    // Clamp values
    const start = Math.max(this._rowStart, 0);
    const end = Math.min(this._rowEnd, this._rowCount - 1);

    // Reset debouncer (this happens before render callback as the render could trigger it again)
    this._rowStart = undefined;
    this._rowEnd = undefined;

    // Run render callback
    this._renderCallback(start, end);
    this._runRefreshCallbacks();
  }

  private _runRefreshCallbacks(): void {
    // Callbacks queued while these run wait for the next frame, so a callback that re-queues
    // itself can't keep this frame running forever
    const callbacks = this._refreshCallbacks;
    this._refreshCallbacks = [];
    let next = 0;
    try {
      while (next < callbacks.length) {
        callbacks[next++](0);
      }
    } finally {
      // A throwing callback must not drop the ones after it
      if (next < callbacks.length) {
        this._refreshCallbacks = callbacks.slice(next).concat(this._refreshCallbacks);
      }
    }
  }
}
