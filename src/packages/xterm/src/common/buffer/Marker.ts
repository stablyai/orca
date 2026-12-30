/**
 * Copyright (c) 2018 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { dispose, IDisposable } from '../Lifecycle';
import { IMarker } from './Types';
import { Emitter } from '../Event';

export interface IMarkerOwner {
  _removeMarker(marker: Marker): void;
}

export class Marker implements IMarker {
  private static _nextId = 1;

  public isDisposed: boolean = false;
  private _disposables: IDisposable[] | undefined;

  private readonly _id: number = Marker._nextId++;
  public get id(): number { return this._id; }

  private readonly _onDispose = new Emitter<void>();
  public readonly onDispose = this._onDispose.event;

  // Orca: buffer-owned fields for O(1) removal and centralized line updates without per-marker Event listeners.
  public _index: number = -1;

  constructor(
    public line: number,
    public readonly _followReflow: boolean = false,
    private _owner?: IMarkerOwner
  ) {
  }

  public dispose(): void {
    if (this.isDisposed) {
      return;
    }
    this.isDisposed = true;
    this.line = -1;
    if (this._owner) {
      const owner = this._owner;
      this._owner = undefined;
      owner._removeMarker(this);
    }
    // Emit before super.dispose such that dispose listeners get a chance to react
    this._onDispose.fire();
    this._onDispose.dispose();
    if (this._disposables) {
      dispose(this._disposables);
      this._disposables.length = 0;
    }
  }

  public register<T extends IDisposable>(disposable: T): T {
    (this._disposables ??= []).push(disposable);
    return disposable;
  }
}
