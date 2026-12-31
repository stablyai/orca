
/**
 * Copyright (c) 2019 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { TimeoutTimer } from '../Async';
import { Disposable, toDisposable } from '../Lifecycle';
import { Emitter } from '../Event';

const enum Constants {
  /**
   * Safety watermark to avoid memory exhaustion and browser engine crash on fast data input.
   * Enable flow control to avoid this limit and make sure that your backend correctly
   * propagates this to the underlying pty. (see docs for further instructions)
   * Since this limit is meant as a safety parachute to prevent browser crashs,
   * it is set to a very high number. Typically xterm.js gets unresponsive with
   * a 100 times lower number (>500 kB).
   */
  DISCARD_WATERMARK = 50000000, // ~50 MB
  /**
   * The max number of ms to spend on writes before allowing the renderer to
   * catch up with a 0ms setTimeout. A value of < 33 to keep us close to
   * 30fps, and a value of < 16 to try to run at 60fps. Of course, the real FPS
   * depends on the time it takes for the renderer to draw the frame.
   */
  WRITE_TIMEOUT_MS = 12,
  /**
   * Threshold of max held chunks in the write buffer, that were already processed.
   * This is a tradeoff between extensive write buffer shifts (bad runtime) and high
   * memory consumption by data thats not used anymore.
   */
  WRITE_BUFFER_LENGTH_THRESHOLD = 50
}

// Orca: yield to paint and input without Chromium's nested timeout delay. Share one channel across panes.
class BrowserWriteTimer {
  private static _channel: MessageChannel | undefined;
  private static _pending = new Map<number, () => void>();
  private static _nextId = 0;
  private _id = 0;

  public cancelAndSet(runner: () => void): void {
    this.cancel();
    if (!BrowserWriteTimer._channel) {
      BrowserWriteTimer._channel = new window.MessageChannel();
      BrowserWriteTimer._channel.port1.onmessage = ({ data }) => {
        const callback = BrowserWriteTimer._pending.get(data);
        BrowserWriteTimer._pending.delete(data);
        callback?.();
      };
    }
    this._id = ++BrowserWriteTimer._nextId;
    BrowserWriteTimer._pending.set(this._id, runner);
    BrowserWriteTimer._channel.port2.postMessage(this._id);
  }

  public cancel(): void {
    BrowserWriteTimer._pending.delete(this._id);
  }

  public dispose(): void {
    this.cancel();
    const channel = BrowserWriteTimer._channel;
    if (channel && BrowserWriteTimer._pending.size === 0) {
      channel.port1.close();
      channel.port2.close();
      BrowserWriteTimer._channel = undefined;
    }
  }
}

// Orca: notification failures still owe the caller a parser-completion callback.
export class WriteNotificationError {
  constructor(public readonly error: unknown) {}
}

type WriteCallback = (() => void) & { onWriteFailure?: (error: unknown) => void };

export class WriteBuffer extends Disposable {
  private _writeBuffer: (string | Uint8Array)[] = [];
  private _callbacks: (WriteCallback | undefined)[] = [];
  public reportWriteError?: (error: unknown, kind: 'discard' | 'notification') => void;
  private _pendingData = 0;
  private _bufferOffset = 0;
  private _blockSyncDrain = false;
  private _syncCalls = 0;
  private _didUserInput = false;
  // Set while the chunk at _bufferOffset waits on an async parser handler.
  private _isAwaitingAsyncHandler = false;

  private readonly _innerWriteTimer = this._register(
    !__HEADLESS_FAST_PATH__ && typeof document !== 'undefined' && typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function' && typeof window.MessageChannel === 'function'
      ? new BrowserWriteTimer() : new TimeoutTimer()
  );
  private readonly _onWriteParsed = this._register(new Emitter<void>());
  public readonly onWriteParsed = this._onWriteParsed.event;

  constructor(private _action: (data: string | Uint8Array, promiseResult?: boolean) => void | Promise<boolean>) {
    super();
    this._register(toDisposable(() => {
      this._resetQueue();
    }));
  }

  public handleUserInput(): void {
    this._didUserInput = true;
  }

  /**
   * Flushes all pending writes synchronously. This is useful when you need to
   * ensure all queued data is processed before performing an operation that
   * depends upon everything being parsed like resize.
   *
   * Note: With async parser handlers this stops at the first returned promise.
   * The async write loop resumes from there once it settles.
   */
  public flushSyncAttempt(): void {
    this._drainSync(true);
  }

  private _drainSync(notify: boolean): void {
    if (this._store.isDisposed || this._blockSyncDrain || this._isAwaitingAsyncHandler) {
      return;
    }
    const startTime = notify ? performance.now() : 0;
    let didProcess = false;
    while (this._bufferOffset < this._writeBuffer.length) {
      if (!this._processChunk(startTime, true)) {
        break;
      }
      didProcess = true;
    }
    if (!this._isAwaitingAsyncHandler) {
      if (notify) this._innerWriteTimer.cancel();
      this._resetQueue();
    }
    if (notify && didProcess) {
      this._onWriteParsed.fire();
    }
  }

  // Orca: parser events may resize the terminal while this chunk still owns the decode buffer.
  private _processChunk(startTime: number, sync: boolean, promiseResult?: boolean): boolean {
    const data = this._writeBuffer[this._bufferOffset];
    this._blockSyncDrain = true;
    let parsed = false;
    try {
      const result = this._action(data, promiseResult);
      if (result) {
        /**
         * If we get a promise as return value, we re-schedule the continuation
         * as thenable on the promise and exit right away.
         *
         * The exit here means, that we block input processing at the current active chunk,
         * the exact execution position within the chunk is preserved by the saved
         * stack content in InputHandler and EscapeSequenceParser.
         *
         * Resuming happens automatically from that saved stack state.
         * Also the resolved promise value is passed along the callstack to
         * `EscapeSequenceParser.parse` to correctly resume the stopped handler loop.
         *
         * Exceptions on async handlers will be logged to console async, but do not interrupt
         * the input processing (continues with next handler at the current input position).
         */
        this._resumeAfterAsyncHandler(result, startTime || performance.now());
        return false;
      }
      // Retire the chunk before its callback can synchronously flush the remaining queue.
      const cb = this._callbacks[this._bufferOffset++];
      this._pendingData -= data.length;
      parsed = true;
      this._blockSyncDrain = sync;
      if (cb) cb();
      return true;
    } catch (error) {
      // A failing handler may already have applied part of this chunk. Never replay it.
      if (!parsed) {
        const callback = this._callbacks[this._bufferOffset++];
        this._pendingData -= data.length;
        const notification = error instanceof WriteNotificationError ? error : undefined;
        try {
          if (notification) {
            this._blockSyncDrain = sync;
            callback?.();
            if (this.reportWriteError) {
              this.reportWriteError(notification.error, 'notification');
              return true;
            }
          } else {
            try {
              this.reportWriteError?.(error, 'discard');
            } finally {
              callback?.onWriteFailure?.(error);
            }
          }
        } catch {
          // The original failure takes precedence over cleanup.
        }
        if (notification) error = notification.error;
      }
      if (!this._isAwaitingAsyncHandler) {
        if (this._bufferOffset < this._writeBuffer.length) {
          this._scheduleInnerWrite();
        } else {
          this._resetQueue();
        }
      }
      throw error;
    } finally {
      this._blockSyncDrain = false;
    }
  }

  private _resetQueue(): void {
    this._pendingData = 0;
    this._bufferOffset = 0;
    this._syncCalls = 0;
    this._writeBuffer.length = 0;
    this._callbacks.length = 0;
  }

  /**
   * @deprecated Unreliable, to be removed soon.
   */
  public writeSync(data: string | Uint8Array, maxSubsequentCalls?: number): void {
    if (this._store.isDisposed) {
      return;
    }
    // stop writeSync recursions with maxSubsequentCalls argument
    // This is dangerous to use as it will lose the current data chunk
    // and return immediately.
    if (maxSubsequentCalls !== undefined && this._blockSyncDrain && this._syncCalls > maxSubsequentCalls) {
      // comment next line if a whole loop block should only contain x `writeSync` calls
      // (total flat vs. deep nested limit)
      this._syncCalls = 0;
      return;
    }
    // append chunk to buffer
    this._pendingData += data.length;
    this._writeBuffer.push(data);
    this._callbacks.push(undefined);

    if (!this._isAwaitingAsyncHandler) {
      // A recursive chain can span yields. Only an independent caller starts a new chain.
      this._syncCalls = this._blockSyncDrain ? this._syncCalls + 1 : 1;
      this._drainSync(false);
    }
  }

  public write(data: string | Uint8Array, callback?: WriteCallback): void {
    if (this._store.isDisposed) {
      return;
    }
    if (this._pendingData > Constants.DISCARD_WATERMARK) {
      throw new Error('write data discarded, use flow control to avoid losing data');
    }

    // schedule chunk processing for next event loop run
    if (!this._writeBuffer.length) {
      this._bufferOffset = 0;

      // If this is the first write call after the user has done some input,
      // parse it immediately to minimize input latency,
      // otherwise schedule for the next event
      if (this._didUserInput) {
        this._didUserInput = false;
        this._pendingData += data.length;
        this._writeBuffer.push(data);
        this._callbacks.push(callback);
        this._innerWrite();
        return;
      }

      this._scheduleInnerWrite();
    }

    this._pendingData += data.length;
    this._writeBuffer.push(data);
    this._callbacks.push(callback);
  }

  /**
   * Inner write call, that enters the sliced chunk processing by timing.
   *
   * `lastTime` indicates, when the last _innerWrite call had started.
   * It is used to aggregate async handler execution under a timeout constraint
   * effectively lowering the redrawing needs, schematically:
   *
   *   macroTask _innerWrite:
   *     if (performance.now() - (lastTime | 0) < Constants.WRITE_TIMEOUT_MS):
   *        schedule microTask _innerWrite(lastTime)
   *     else:
   *        schedule macroTask _innerWrite(0)
   *
   *   overall execution order on task queues:
   *
   *   macrotasks:  [...]  -->  _innerWrite(0)  -->  [...]  -->  screenUpdate  -->  [...]
   *         m  t:                    |
   *         i  a:                  [...]
   *         c  s:                    |
   *         r  k:              while < timeout:
   *         o  s:                _innerWrite(timeout)
   *
   * `promiseResult` depicts the promise resolve value of an async handler.
   * This value gets carried forward through all saved stack states of the
   * paused parser for proper continuation.
   *
   * Note, for pure sync code `lastTime` and `promiseResult` have no meaning.
   */
  private _scheduleInnerWrite(lastTime: number = 0, promiseResult: boolean = true): void {
    if (this._store.isDisposed) {
      return;
    }
    this._innerWriteTimer.cancelAndSet(() => this._innerWrite(lastTime, promiseResult), 0);
  }

  protected _innerWrite(lastTime: number = 0, promiseResult: boolean = true): void {
    if (this._store.isDisposed) {
      return;
    }
    this._isAwaitingAsyncHandler = false;
    const startTime = lastTime || performance.now();
    while (this._writeBuffer.length > this._bufferOffset) {
      if (!this._processChunk(startTime, false, promiseResult) || this._isAwaitingAsyncHandler) {
        return;
      }
      if (performance.now() - startTime >= Constants.WRITE_TIMEOUT_MS) {
        break;
      }
    }
    if (this._writeBuffer.length > this._bufferOffset) {
      // Allow renderer to catch up before processing the next batch
      // trim already processed chunks if we are above threshold
      if (this._bufferOffset > Constants.WRITE_BUFFER_LENGTH_THRESHOLD) {
        this._writeBuffer = this._writeBuffer.slice(this._bufferOffset);
        this._callbacks = this._callbacks.slice(this._bufferOffset);
        this._bufferOffset = 0;
      }
      this._scheduleInnerWrite();
    } else {
      this._resetQueue();
    }
    this._onWriteParsed.fire();
  }

  /**
   * Resumes the chunk at `_bufferOffset` once its async handler's `result` settles.
   */
  private _resumeAfterAsyncHandler(result: Promise<boolean>, startTime: number): void {
    // A callback may have scheduled another drain. Only the promise can resume this chunk.
    this._innerWriteTimer.cancel();
    this._isAwaitingAsyncHandler = true;

    /**
     * If a promise takes long to resolve, we should schedule continuation behind setTimeout.
     * This might already be too late, if our .then enters really late (executor + prev thens
     * took very long). This cannot be solved here for the handler itself (it is the handlers
     * responsibility to slice hard work), but we can at least schedule a screen update as we
     * gain control.
     */
    const continuation: (r: boolean) => void = (r: boolean) => {
      if (this._store.isDisposed) {
        return;
      }
      if (performance.now() - startTime >= Constants.WRITE_TIMEOUT_MS) {
        this._scheduleInnerWrite(0, r);
      } else {
        this._innerWrite(startTime, r);
      }
    };

    /**
     * Optimization considerations:
     * The continuation above favors FPS over throughput by eval'ing `startTime` on resolve.
     * This might schedule too many screen updates with bad throughput drops (in case a slow
     * resolving handler sliced its work properly behind setTimeout calls). We cannot spot
     * this condition here, also the renderer has no way to spot nonsense updates either.
     * FIXME: A proper fix for this would track the FPS at the renderer entry level separately.
     *
     * If favoring of FPS shows bad throughput impact, use the following instead. It favors
     * throughput by eval'ing `startTime` upfront pulling at least one more chunk into the
     * current microtask queue (executed before setTimeout).
     */
    // const continuation: (r: boolean) => void = performance.now() - startTime >=
    //     Constants.WRITE_TIMEOUT_MS
    //   ? r => setTimeout(() => this._innerWrite(0, r))
    //   : r => this._innerWrite(startTime, r);

    // Handle exceptions synchronously to current band position, idea:
    // 1. spawn a single microtask which we allow to throw hard
    // 2. spawn a promise immediately resolving to `true`
    // (executed on the same queue, thus properly aligned before continuation happens)
    result.catch(err => {
      queueMicrotask(() => {throw err;});
      return Promise.resolve(false);
    }).then(continuation);
  }
}
