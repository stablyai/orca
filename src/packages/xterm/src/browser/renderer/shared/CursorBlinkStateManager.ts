/**
 * Copyright (c) 2017 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { RendererConstants } from './Constants';
import { addDisposableListener } from '../../Dom';
import { ICoreBrowserService } from '../../services/Services';
import { Disposable, toDisposable } from '../../../common/Lifecycle';
import { ICoreService } from '../../../common/services/Services';

export class CursorBlinkStateManager extends Disposable {
  private _focused: boolean;
  private _viewportVisible = true;
  private _blinking = false;
  private _cancel: (() => void) | undefined;
  private _cursorVisible = true;

  constructor(
    private readonly _onChange: (visible: boolean) => void,
    private readonly _intervalMs: number,
    private readonly _coreBrowserService: ICoreBrowserService,
    coreService: ICoreService,
    element: HTMLElement
  ) {
    super();
    this._focused = _coreBrowserService.isFocused;
    this._register(coreService.onUserInput(isMouseReport => {
      if (!isMouseReport) {
        this.restartBlinkAnimation();
      }
    }));
    this._register(addDisposableListener(element, 'mousedown', () => this.restartBlinkAnimation()));
    this._register(_coreBrowserService.onWindowChange(() => this.restartBlinkAnimation()));
    this._register(toDisposable(() => this._cancel?.()));
  }

  public get isCursorVisible(): boolean {
    return this._cursorVisible;
  }

  public setFocused(focused: boolean): void {
    this._focused = focused;
    this.restartBlinkAnimation();
  }

  public setViewportVisible(visible: boolean): void {
    this._viewportVisible = visible;
    this.restartBlinkAnimation();
  }

  public setBlinking(blinking: boolean): void {
    if (this._blinking !== blinking) {
      this._blinking = blinking;
      this.restartBlinkAnimation();
    }
  }

  public restartBlinkAnimation(): void {
    this._stop();
    if (!this._focused || !this._viewportVisible || !this._blinking) {
      return;
    }
    const win = this._coreBrowserService.window;
    const interval = win.setInterval(() => {
      this._cursorVisible = !this._cursorVisible;
      this._onChange(this._cursorVisible);
    }, this._intervalMs);
    const idleTimeout = win.setTimeout(() => this._stop(), RendererConstants.CURSOR_BLINK_IDLE_TIMEOUT);
    this._cancel = () => {
      win.clearInterval(interval);
      win.clearTimeout(idleTimeout);
    };
  }

  private _stop(): void {
    this._cancel?.();
    this._cancel = undefined;
    if (!this._cursorVisible) {
      this._cursorVisible = true;
      this._onChange(true);
    }
  }
}
