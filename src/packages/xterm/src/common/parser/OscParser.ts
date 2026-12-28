/**
 * Copyright (c) 2019 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { IOscHandler, OscFallbackHandlerType, IOscParser, ISubParserStackState } from './Types';
import { OscState, ParserConstants } from './Constants';
import { utf32ToString } from '../input/TextDecoder';
import { IDisposable } from '../Types';
import { LimitedStringBuilder } from '../StringBuilder';

const EMPTY_HANDLERS: IOscHandler[] = [];

export class OscParser implements IOscParser {
  private _state = OscState.START;
  private _active = EMPTY_HANDLERS;
  private _id = -1;
  private _handlers: Map<number, IOscHandler[]> | undefined = undefined;
  private _handlerFb: OscFallbackHandlerType = () => { };
  private _builtinHandler: ((ident: number, data: string) => boolean) | undefined = undefined;
  private _builtinCleared: Set<number> | undefined = undefined;
  private _builtinData: LimitedStringBuilder | undefined = undefined;
  private _builtinChunk = '';
  private _builtinHasChunk = false;
  private _builtinUsingBuilder = false;
  private _builtinActive = false;
  private _builtinHitLimit = false;
  private _handled = false;
  private _stack: ISubParserStackState = {
    paused: false,
    loopPosition: 0,
    fallThrough: false
  };

  public setBuiltinHandler(handle: (ident: number, data: string) => boolean): void {
    this._builtinHandler = handle;
  }

  private _isBuiltinOscId(id: number): boolean {
    if (id >= 0 && id <= 12) {
      return ((0x1d17 >>> id) & 1) !== 0;
    }
    return id === 104 || id === 110 || id === 111 || id === 112;
  }

  public registerHandler(ident: number, handler: IOscHandler): IDisposable {
    const handlers = (this._handlers ??= new Map<number, IOscHandler[]>());
    let handlerList = handlers.get(ident);
    if (handlerList === undefined) {
      handlerList = [];
      handlers.set(ident, handlerList);
    }
    handlerList.push(handler);
    return {
      dispose: () => {
        const handlerIndex = handlerList.indexOf(handler);
        if (handlerIndex !== -1) {
          handlerList.splice(handlerIndex, 1);
        }
      }
    };
  }
  public clearHandler(ident: number): void {
    this._handlers?.delete(ident);
    if (this._builtinHandler !== undefined) {
      (this._builtinCleared ??= new Set<number>()).add(ident);
    }
  }
  public setHandlerFallback(handler: OscFallbackHandlerType): void {
    this._handlerFb = handler;
  }

  public dispose(): void {
    this._handlers = undefined;
    this._builtinHandler = undefined;
    this._builtinCleared = undefined;
    this._builtinData = undefined;
    this._builtinChunk = '';
    this._builtinHasChunk = false;
    this._builtinUsingBuilder = false;
    this._builtinActive = false;
    this._handled = false;
    this._handlerFb = () => { };
    this._active = EMPTY_HANDLERS;
  }

  private _resetBuiltin(): void {
    this._builtinActive = false;
    this._builtinHitLimit = false;
    this._builtinHasChunk = false;
    this._builtinChunk = '';
    if (this._builtinUsingBuilder) {
      this._builtinData!.reset();
      this._builtinUsingBuilder = false;
    }
  }

  public reset(suppressCleanupErrors = false): void {
    // force cleanup handlers if payload was already sent
    if (this._state === OscState.PAYLOAD) {
      for (let j = this._stack.paused ? this._stack.loopPosition - 1 : this._active.length - 1; j >= 0; --j) {
        try {
          this._active[j].end(false);
        } catch (error) {
          if (!suppressCleanupErrors) throw error;
        }
      }
    }
    if (this._builtinActive) {
      this._resetBuiltin();
    }
    this._stack.paused = false;
    this._handled = false;
    this._active = EMPTY_HANDLERS;
    this._id = -1;
    this._state = OscState.START;
  }

  private _start(): void {
    const custom = this._handlers !== undefined ? this._handlers.get(this._id) : undefined;
    this._active = custom && custom.length ? custom : EMPTY_HANDLERS;
    this._builtinActive = this._builtinHandler !== undefined
      && this._isBuiltinOscId(this._id)
      && (this._builtinCleared === undefined || !this._builtinCleared.has(this._id));
    if (this._builtinActive) {
      this._builtinHitLimit = false;
      this._builtinHasChunk = false;
      this._builtinChunk = '';
      this._builtinUsingBuilder = false;
    }
    if (!this._active.length && !this._builtinActive) {
      this._handlerFb(this._id, 'START');
    } else {
      for (let j = this._active.length - 1; j >= 0; j--) {
        this._active[j].start();
      }
    }
  }

  private _put(data: Uint32Array, start: number, end: number): void {
    if (!this._active.length && !this._builtinActive) {
      this._handlerFb(this._id, 'PUT', utf32ToString(data, start, end));
    } else {
      if (this._builtinActive && !this._builtinHitLimit) {
        const text = utf32ToString(data, start, end);
        if (!this._builtinHasChunk) {
          if (text.length > ParserConstants.PAYLOAD_LIMIT) {
            this._builtinHitLimit = true;
          } else {
            this._builtinChunk = text;
            this._builtinHasChunk = true;
          }
        } else {
          const builder = (this._builtinData ??= new LimitedStringBuilder(ParserConstants.PAYLOAD_LIMIT));
          if (!this._builtinUsingBuilder) {
            builder.reset();
            this._builtinUsingBuilder = true;
            if (builder.append(this._builtinChunk)) {
              this._builtinHitLimit = true;
            }
            this._builtinChunk = '';
          }
          if (!this._builtinHitLimit && builder.append(text)) {
            this._builtinHitLimit = true;
          }
        }
      }
      for (let j = this._active.length - 1; j >= 0; j--) {
        this._active[j].put(data, start, end);
      }
    }
  }

  public start(): void {
    // always reset leftover handlers
    this.reset();
    this._state = OscState.ID;
  }

  /**
   * Put data to current OSC command.
   * Expects the identifier of the OSC command in the form
   * OSC id ; payload ST/BEL
   * Payload chunks are not further processed and get
   * directly passed to the handlers.
   */
  public put(data: Uint32Array, start: number, end: number): void {
    if (this._state === OscState.ABORT) {
      return;
    }
    if (this._state === OscState.ID) {
      while (start < end) {
        const code = data[start++];
        if (code === 0x3b) {
          this._state = OscState.PAYLOAD;
          this._start();
          break;
        }
        if (code < 0x30 || 0x39 < code) {
          this._state = OscState.ABORT;
          return;
        }
        if (this._id === -1) {
          this._id = 0;
        }
        this._id = this._id * 10 + code - 48;
      }
    }
    if (this._state === OscState.PAYLOAD && end - start > 0) {
      this._put(data, start, end);
    }
  }

  /**
   * Indicates end of an OSC command.
   * Whether the OSC got aborted or finished normally
   * is indicated by `success`.
   */
  public end(success: boolean, promiseResult: boolean = true): void | Promise<boolean> {
    if (this._state === OscState.START) {
      return;
    }
    // do nothing if command was faulty
    if (this._state !== OscState.ABORT) {
      // if we are still in ID state and get an early end
      // means that the command has no payload thus we still have
      // to announce START and send END right after
      if (this._state === OscState.ID) {
        this._start();
      }

      if (!this._active.length && !this._builtinActive) {
        this._handlerFb(this._id, 'END', success);
      } else {
        let j = this._active.length - 1;
        let fallThrough = false;
        if (this._stack.paused) {
          j = this._stack.loopPosition - 1;
          fallThrough = this._stack.fallThrough;
          if (!fallThrough && promiseResult === true) {
            this._handled = true;
          }
          this._stack.paused = false;
        } else {
          this._handled = false;
        }
        if (!fallThrough && !this._handled) {
          for (; j >= 0; j--) {
            const handlerResult = this._active[j].end(success);
            if (handlerResult === true) {
              this._handled = true;
              break;
            } else if (handlerResult instanceof Promise) {
              this._stack.paused = true;
              this._stack.loopPosition = j;
              this._stack.fallThrough = false;
              return handlerResult;
            }
          }
          j--;
        }
        // cleanup left over handlers
        // we always have to call .end for proper cleanup,
        // here we use `success` to indicate whether a handler should execute
        for (; j >= 0; j--) {
          const cleanupResult = this._active[j].end(false);
          if (cleanupResult instanceof Promise) {
            this._stack.paused = true;
            this._stack.loopPosition = j;
            this._stack.fallThrough = true;
            return cleanupResult;
          }
        }
        if (this._builtinActive) {
          const runBuiltin = !this._handled && success && !this._builtinHitLimit;
          const payload = runBuiltin
            ? (this._builtinUsingBuilder ? this._builtinData!.toString() : this._builtinChunk)
            : '';
          this._resetBuiltin();
          if (runBuiltin) {
            this._builtinHandler!(this._id, payload);
          }
        }
        this._handled = false;
      }

    }
    this._active = EMPTY_HANDLERS;
    this._id = -1;
    this._state = OscState.START;
  }
}

/**
 * Convenient class to allow attaching string based handler functions
 * as OSC handlers.
 */
export class OscHandler implements IOscHandler {
  private static _payloadLimit = ParserConstants.PAYLOAD_LIMIT;

  private _data = new LimitedStringBuilder(OscHandler._payloadLimit);
  private _hitLimit: boolean = false;

  constructor(private _handler: (data: string) => boolean | Promise<boolean>) { }

  public start(): void {
    this._data.reset();
    this._hitLimit = false;
  }

  public put(data: Uint32Array, start: number, end: number): void {
    if (this._hitLimit) {
      return;
    }
    if (this._data.append(utf32ToString(data, start, end))) {
      this._hitLimit = true;
    }
  }

  public end(success: boolean): boolean | Promise<boolean> {
    let ret: boolean | Promise<boolean> = false;
    if (this._hitLimit) {
      ret = false;
    } else if (success) {
      ret = this._handler(this._data.toString());
      if (ret instanceof Promise) {
        // need to hold data until `ret` got resolved
        // dont care for errors, data will be freed anyway on next start
        return ret.then(res => {
          this._data.reset();
          this._hitLimit = false;
          return res;
        });
      }
    }
    this._data.reset();
    this._hitLimit = false;
    return ret;
  }
}
