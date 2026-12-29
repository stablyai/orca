/**
 * Copyright (c) 2019 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { assert } from 'chai';
import { WriteBuffer } from './WriteBuffer';

// eslint-disable-next-line @typescript-eslint/naming-convention
declare let Buffer: any;

function toBytes(s: string): Uint8Array {
  return Buffer.from(s);
}

function fromBytes(bytes: Uint8Array): string {
  return bytes.toString();
}

class TestWriteBuffer extends WriteBuffer {
  public processOneChunk(): void {
    // An expired time budget makes _innerWrite yield after its first chunk.
    this._innerWrite(-Infinity);
  }
}

class PausingAction {
  public readonly calls: [string | Uint8Array, boolean | undefined][] = [];
  private _resolve: ((value: boolean) => void) | undefined;

  constructor(private readonly _pausedChunk: string) {}

  public readonly action = (data: string | Uint8Array, promiseResult?: boolean): void | Promise<boolean> => {
    this.calls.push([data, promiseResult]);
    if (data === this._pausedChunk && !this._resolve) {
      return new Promise<boolean>(resolve => { this._resolve = resolve; });
    }
  };

  public get chunks(): (string | Uint8Array)[] {
    return this.calls.map(call => call[0]);
  }

  public resolve(value: boolean): void {
    this._resolve!(value);
  }
}

describe('WriteBuffer', () => {
  let wb: WriteBuffer;
  let stack: (string | Uint8Array)[] = [];
  let cbStack: string[] = [];
  beforeEach(() => {
    stack = [];
    cbStack = [];
    wb = new WriteBuffer(data => { stack.push(data); });
  });
  afterEach(() => wb.dispose());
  describe('write input', () => {
    it('string', done => {
      wb.write('a._');
      wb.write('b.x', () => { cbStack.push('b'); });
      wb.write('c._');
      wb.write('d.x', () => { cbStack.push('d'); });
      wb.write('e', () => {
        assert.deepEqual(stack, ['a._', 'b.x', 'c._', 'd.x', 'e']);
        assert.deepEqual(cbStack, ['b', 'd']);
        done();
      });
    });
    it('bytes', done => {
      wb.write(toBytes('a._'));
      wb.write(toBytes('b.x'), () => { cbStack.push('b'); });
      wb.write(toBytes('c._'));
      wb.write(toBytes('d.x'), () => { cbStack.push('d'); });
      wb.write(toBytes('e'), () => {
        assert.deepEqual(stack.map(val => typeof val === 'string' ? '' :  fromBytes(val)), ['a._', 'b.x', 'c._', 'd.x', 'e']);
        assert.deepEqual(cbStack, ['b', 'd']);
        done();
      });
    });
    it('string/bytes mixed', done => {
      wb.write('a._');
      wb.write('b.x', () => { cbStack.push('b'); });
      wb.write(toBytes('c._'));
      wb.write(toBytes('d.x'), () => { cbStack.push('d'); });
      wb.write(toBytes('e'), () => {
        assert.deepEqual(stack.map(val => typeof val === 'string' ? val :  fromBytes(val)), ['a._', 'b.x', 'c._', 'd.x', 'e']);
        assert.deepEqual(cbStack, ['b', 'd']);
        done();
      });
    });
    it('write callback works for empty chunks', done => {
      wb.write('a', () => { cbStack.push('a'); });
      wb.write('', () => { cbStack.push('b'); });
      wb.write(toBytes('c'), () => { cbStack.push('c'); });
      wb.write(new Uint8Array(0), () => { cbStack.push('d'); });
      wb.write('e', () => {
        assert.deepEqual(stack.map(val => typeof val === 'string' ? val :  fromBytes(val)), ['a', '', 'c', '', 'e']);
        assert.deepEqual(cbStack, ['a', 'b', 'c', 'd']);
        done();
      });
    });
    // Orca: both sync entry points share a queue with sliced writes.
    it('writeSync from a callback preserves the remaining writes and empty barriers', async () => {
      await new Promise<void>(resolve => {
        wb.write('a', () => {
          cbStack.push('a');
          wb.writeSync('c');
          resolve();
        });
        wb.write('', () => { cbStack.push('empty'); });
        wb.write('b', () => { cbStack.push('b'); });
      });
      assert.deepEqual(stack, ['a', '', 'b', 'c']);
      assert.deepEqual(cbStack, ['a', 'empty', 'b']);
    });
    it('writeSync queues behind the exact paused chunk until its handler resumes', async () => {
      const handler = new PausingAction('a');
      wb = new WriteBuffer(handler.action);
      wb.handleUserInput();
      wb.write('a', () => { cbStack.push('a'); });
      wb.writeSync('b', 0);
      wb.writeSync('c', 0);
      assert.deepEqual(handler.chunks, ['a']);
      assert.deepEqual(cbStack, []);
      handler.resolve(false);
      await new Promise<void>(resolve => wb.write('', resolve));
      assert.deepEqual(handler.chunks, ['a', 'a', 'b', 'c', '']);
      assert.deepEqual(handler.calls[1], ['a', false]);
      assert.deepEqual(cbStack, ['a']);
    });
    it('writeSync', done => {
      wb.write('a', () => { cbStack.push('a'); });
      wb.write('b', () => { cbStack.push('b'); });
      wb.write('c', () => { cbStack.push('c'); });
      wb.writeSync('d');
      assert.deepEqual(stack, ['a', 'b', 'c', 'd']);
      assert.deepEqual(cbStack, ['a', 'b', 'c']);
      wb.write('x', () => { cbStack.push('x'); });
      wb.write('', () => {
        assert.deepEqual(stack, ['a', 'b', 'c', 'd', 'x', '']);
        assert.deepEqual(cbStack, ['a', 'b', 'c', 'x']);
        done();
      });
    });
    it('writeSync called from action does not overflow callstack - issue #3265', () => {
      wb = new WriteBuffer(data => {
        const num = parseInt(data as string);
        if (num < 10000) {
          wb.writeSync('' + (num + 1));
        }
      });
      wb.writeSync('1');
    });
    it('writeSync maxSubsequentCalls argument', () => {
      let last: string = '';
      wb = new WriteBuffer(data => {
        last = data as string;
        const num = parseInt(data as string);
        if (num < 1000000) {
          wb.writeSync('' + (num + 1), 10);
        }
      });
      wb.writeSync('1', 10);
      assert.equal(last, '11'); // 1 + 10 sub calls = 11
    });
    it('flushSyncAttempt processes all pending writes', done => {
      wb.write('a', () => { cbStack.push('a'); });
      wb.write('b', () => { cbStack.push('b'); });
      wb.write('c', () => { cbStack.push('c'); });
      wb.flushSyncAttempt();
      assert.deepEqual(stack, ['a', 'b', 'c']);
      assert.deepEqual(cbStack, ['a', 'b', 'c']);
      wb.write('x', () => { cbStack.push('x'); });
      wb.write('', () => {
        assert.deepEqual(stack, ['a', 'b', 'c', 'x', '']);
        assert.deepEqual(cbStack, ['a', 'b', 'c', 'x']);
        done();
      });
    });
    it('flushSyncAttempt after a yield does not repeat parsed chunks or callbacks', async () => {
      const buffer = new TestWriteBuffer(data => { stack.push(data); });
      wb = buffer;
      wb.write('a', () => { cbStack.push('a'); });
      wb.write(toBytes('b'), () => { cbStack.push('b'); });
      wb.write('c', () => { cbStack.push('c'); });
      buffer.processOneChunk();
      assert.deepEqual(stack, ['a']);
      assert.deepEqual(cbStack, ['a']);

      wb.flushSyncAttempt();
      assert.deepEqual(stack, ['a', toBytes('b'), 'c']);
      assert.deepEqual(cbStack, ['a', 'b', 'c']);
      // Let the previously scheduled continuation run before a new write can replace it.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      assert.deepEqual(stack, ['a', toBytes('b'), 'c']);
      assert.deepEqual(cbStack, ['a', 'b', 'c']);
      await new Promise<void>(resolve => wb.write('d', resolve));
      assert.deepEqual(stack, ['a', toBytes('b'), 'c', 'd']);
      assert.deepEqual(cbStack, ['a', 'b', 'c']);
    });
    it('flushSyncAttempt from a write callback does not repeat parsed chunks or callbacks', async () => {
      await new Promise<void>(resolve => {
        wb.write('a', () => {
          cbStack.push('a');
          wb.flushSyncAttempt();
        });
        wb.write('b', () => {
          cbStack.push('b');
          resolve();
        });
      });
      assert.deepEqual(stack, ['a', 'b']);
      assert.deepEqual(cbStack, ['a', 'b']);
      await new Promise<void>(resolve => wb.write('c', resolve));
      assert.deepEqual(stack, ['a', 'b', 'c']);
    });
    it('flushSyncAttempt processes empty chunks and their callbacks', () => {
      wb.write('a', () => { cbStack.push('a'); });
      wb.write('', () => { cbStack.push('empty string'); });
      wb.write(new Uint8Array(0), () => { cbStack.push('empty bytes'); });
      wb.write('b', () => { cbStack.push('b'); });
      wb.flushSyncAttempt();
      assert.deepEqual(stack, ['a', '', new Uint8Array(0), 'b']);
      assert.deepEqual(cbStack, ['a', 'empty string', 'empty bytes', 'b']);
    });
    it('flushSyncAttempt includes writes queued by a callback', () => {
      wb.write('a', () => {
        cbStack.push('a');
        wb.write('c', () => { cbStack.push('c'); });
      });
      wb.write('b', () => { cbStack.push('b'); });
      wb.flushSyncAttempt();
      assert.deepEqual(stack, ['a', 'b', 'c']);
      assert.deepEqual(cbStack, ['a', 'b', 'c']);
    });
    it('flushSyncAttempt leaves a chunk paused in an async handler to its continuation', async () => {
      const handler = new PausingAction('b');
      wb = new WriteBuffer(handler.action);
      wb.write('a', () => { cbStack.push('a'); });
      wb.write('b', () => { cbStack.push('b'); });
      wb.write('c', () => { cbStack.push('c'); });
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      assert.deepEqual(handler.chunks, ['a', 'b']);
      wb.flushSyncAttempt();
      assert.deepEqual(handler.chunks, ['a', 'b']);
      assert.deepEqual(cbStack, ['a']);
      handler.resolve(false);
      await new Promise<void>(resolve => wb.write('d', resolve));
      assert.deepEqual(handler.chunks, ['a', 'b', 'b', 'c', 'd']);
      assert.deepEqual(handler.calls[2], ['b', false]);
      assert.deepEqual(cbStack, ['a', 'b', 'c']);
    });
    it('flushSyncAttempt leaves a resolved chunk to its continuation scheduled behind setTimeout', async () => {
      const handler = new PausingAction('a');
      const buffer = new TestWriteBuffer(handler.action);
      wb = buffer;
      wb.write('a');
      wb.write('b');
      buffer.processOneChunk();
      handler.resolve(true);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      wb.flushSyncAttempt();
      assert.deepEqual(handler.chunks, ['a']);
      await new Promise<void>(resolve => wb.write('c', resolve));
      assert.deepEqual(handler.calls, [['a', true], ['a', true], ['b', true], ['c', true]]);
    });
    it('flushSyncAttempt stops at a chunk that starts an async handler', async () => {
      const handler = new PausingAction('b');
      wb = new WriteBuffer(handler.action);
      wb.write('a', () => { cbStack.push('a'); });
      wb.write('b', () => { cbStack.push('b'); });
      wb.write('c', () => { cbStack.push('c'); });
      wb.flushSyncAttempt();
      assert.deepEqual(handler.chunks, ['a', 'b']);
      assert.deepEqual(cbStack, ['a']);
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      assert.deepEqual(handler.chunks, ['a', 'b']);
      handler.resolve(true);
      await new Promise<void>(resolve => wb.write('d', resolve));
      assert.deepEqual(handler.chunks, ['a', 'b', 'b', 'c', 'd']);
      assert.deepEqual(handler.calls[2], ['b', true]);
      assert.deepEqual(cbStack, ['a', 'b', 'c']);
    });
    it('flushSyncAttempt from a write callback leaves a chunk it paused to the async write loop', async () => {
      const handler = new PausingAction('b');
      wb = new WriteBuffer(handler.action);
      wb.write('a', () => {
        cbStack.push('a');
        wb.flushSyncAttempt();
      });
      wb.write('b', () => { cbStack.push('b'); });
      wb.write('c', () => { cbStack.push('c'); });
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      assert.deepEqual(handler.chunks, ['a', 'b']);
      assert.deepEqual(cbStack, ['a']);
      handler.resolve(true);
      await new Promise<void>(resolve => wb.write('d', resolve));
      assert.deepEqual(handler.chunks, ['a', 'b', 'b', 'c', 'd']);
      assert.deepEqual(handler.calls[2], ['b', true]);
      assert.deepEqual(cbStack, ['a', 'b', 'c']);
    });
    it('a write loop scheduled before flushSyncAttempt does not resume a later paused chunk', async () => {
      const handler = new PausingAction('b');
      wb = new WriteBuffer(handler.action);
      wb.write('a');
      wb.flushSyncAttempt();
      wb.handleUserInput();
      wb.write('b', () => { cbStack.push('b'); });
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      assert.deepEqual(handler.chunks, ['a', 'b']);
      handler.resolve(true);
      await new Promise<void>(resolve => wb.write('c', resolve));
      assert.deepEqual(handler.chunks, ['a', 'b', 'b', 'c']);
      assert.deepEqual(handler.calls[2], ['b', true]);
      assert.deepEqual(cbStack, ['b']);
    });
    it('flushSyncAttempt with no pending writes is a no-op', () => {
      wb.flushSyncAttempt();
      assert.deepEqual(stack, []);
      assert.deepEqual(cbStack, []);
    });
    it('flushSyncAttempt fires onWriteParsed', () => {
      let parsed = 0;
      wb.onWriteParsed(() => parsed++);
      wb.write('a');
      wb.write('b');
      assert.equal(parsed, 0);
      wb.flushSyncAttempt();
      assert.equal(parsed, 1);
    });
    it('flushSyncAttempt with no pending writes does not fire onWriteParsed', () => {
      let parsed = 0;
      wb.onWriteParsed(() => parsed++);
      wb.flushSyncAttempt();
      assert.equal(parsed, 0);
    });
    it('dispose cancels scheduled innerWrite', done => {
      wb.write('a');
      wb.dispose();
      setTimeout(() => {
        assert.deepEqual(stack, []);
        done();
      }, 20);
    });
    it('dispose does not fire onWriteParsed for pending writes', done => {
      let parsed = 0;
      wb.onWriteParsed(() => parsed++);
      wb.write('a');
      wb.dispose();
      setTimeout(() => {
        assert.equal(parsed, 0);
        done();
      }, 20);
    });
    it('write after dispose is a no-op', done => {
      wb.dispose();
      wb.write('a');
      setTimeout(() => {
        assert.deepEqual(stack, []);
        done();
      }, 20);
    });
    it('dispose is idempotent', done => {
      wb.write('a');
      wb.dispose();
      wb.dispose();
      setTimeout(() => {
        assert.deepEqual(stack, []);
        done();
      }, 20);
    });
    it('async handler continuation is skipped after dispose', done => {
      let resolve!: (value: boolean) => void;
      const pending = new Promise<boolean>(r => { resolve = r; });
      wb = new WriteBuffer(() => pending);
      wb.write('a');
      wb.dispose();
      resolve(true);
      setTimeout(() => {
        assert.deepEqual(stack, []);
        done();
      }, 20);
    });
    it('handleUserInput still processes first chunk synchronously', () => {
      wb.handleUserInput();
      wb.write('a');
      assert.deepEqual(stack, ['a']);
    });
    it('flushSyncAttempt after dispose is a no-op', done => {
      wb.write('a');
      wb.dispose();
      wb.flushSyncAttempt();
      setTimeout(() => {
        assert.deepEqual(stack, []);
        done();
      }, 20);
    });
    it('writeSync after dispose is a no-op', () => {
      wb.dispose();
      wb.writeSync('a');
      assert.deepEqual(stack, []);
    });
  });
});
