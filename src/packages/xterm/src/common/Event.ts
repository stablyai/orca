/**
 * Copyright (c) 2024-2026 The xterm.js authors. All rights reserved.
 * @license MIT
 *
 * Minimal event utilities for xterm.js core.
 * Simplified from VS Code's event.ts - no leak detection/profiling.
 */

import { IDisposable, DisposableStore, toDisposable } from './Lifecycle';

export interface IEvent<T> {
  (listener: (e: T) => any, thisArgs?: any, disposables?: IDisposable[] | DisposableStore): IDisposable;
}

const enum EmitterState { Mutable, Shared, Disposed }

export class Emitter<T> {
  private _listeners: { fn: (e: T) => any, thisArgs: any }[] | undefined = undefined;
  private _state = EmitterState.Mutable;
  private _event: IEvent<T> | undefined;

  public get event(): IEvent<T> {
    if (this._event) {
      return this._event;
    }
    this._event = (listener: (e: T) => any, thisArgs?: any, disposables?: IDisposable[] | DisposableStore) => {
      if (this._state === EmitterState.Disposed) {
        return toDisposable(() => {});
      }

      const entry = { fn: listener, thisArgs };
      // `push` reserves room for 17 entries; every marker has two listeners.
      if (this._listeners === undefined) {
        this._listeners = [entry];
      } else if (this._listeners.length === 1) {
        this._listeners = [this._listeners[0], entry];
        this._state = EmitterState.Mutable;
      } else {
        this._prepareMutation();
        this._listeners.push(entry);
      }

      const result = toDisposable(() => {
        if (this._listeners === undefined) {
          return;
        }
        const idx = this._listeners.indexOf(entry);
        if (idx !== -1) {
          this._prepareMutation();
          this._listeners.splice(idx, 1);
        }
      });

      if (disposables) {
        if (Array.isArray(disposables)) {
          disposables.push(result);
        } else {
          disposables.add(result);
        }
      }

      return result;
    };
    return this._event;
  }

  private _prepareMutation(): void {
    if (this._state === EmitterState.Shared && this._listeners !== undefined) {
      this._listeners = this._listeners.slice();
      this._state = EmitterState.Mutable;
    }
  }

  public fire(event: T): void {
    const listeners = this._listeners;
    if (this._state === EmitterState.Disposed || listeners === undefined || !listeners.length) {
      return;
    }
    if (listeners.length === 1) {
      listeners[0].fn.call(listeners[0].thisArgs, event);
      return;
    }
    // Preserve dispatch order during reentrant changes, copying at most once per snapshot.
    this._state = EmitterState.Shared;
    for (let i = 0, len = listeners.length; i < len; ++i) {
      listeners[i].fn.call(listeners[i].thisArgs, event);
    }
  }

  public dispose(): void {
    if (this._state === EmitterState.Disposed) {
      return;
    }
    this._state = EmitterState.Disposed;
    this._listeners = undefined;
  }
}

export namespace EventUtils {
  export function forward<T>(from: IEvent<T>, to: Emitter<T>): IDisposable {
    return from(e => to.fire(e));
  }

  export function map<I, O>(event: IEvent<I>, map: (i: I) => O): IEvent<O> {
    return (listener: (e: O) => any, thisArgs?: any, disposables?: IDisposable[] | DisposableStore) => {
      return event(i => listener.call(thisArgs, map(i)), undefined, disposables);
    };
  }

  export function any<T>(...events: IEvent<T>[]): IEvent<T>;
  export function any(...events: IEvent<any>[]): IEvent<void>;
  export function any<T>(...events: IEvent<T>[]): IEvent<T> {
    return (listener: (e: T) => any, thisArgs?: any, disposables?: IDisposable[] | DisposableStore) => {
      const store = new DisposableStore();
      for (const event of events) {
        store.add(event(e => listener.call(thisArgs, e)));
      }
      if (disposables) {
        if (Array.isArray(disposables)) {
          disposables.push(store);
        } else {
          disposables.add(store);
        }
      }
      return store;
    };
  }

  export function runAndSubscribe<T>(event: IEvent<T>, handler: (e: T) => void, initial: T): IDisposable;
  export function runAndSubscribe<T>(event: IEvent<T>, handler: (e: T | undefined) => void): IDisposable;
  export function runAndSubscribe<T>(event: IEvent<T>, handler: (e: T | undefined) => void, initial?: T): IDisposable {
    handler(initial);
    return event(e => handler(e));
  }
}
