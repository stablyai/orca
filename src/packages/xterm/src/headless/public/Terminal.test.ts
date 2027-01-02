/**
 * Copyright (c) 2019 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { deepStrictEqual, strictEqual, throws } from 'assert';
import { Terminal } from './Terminal';
import { ITerminalOptions } from '@xterm/headless';

let term: Terminal;

describe('Headless API Tests', function (): void {
  beforeEach(() => {
    // Create default terminal to be used by most tests
    term = new Terminal({ allowProposedApi: true });
  });

  it('Default options', async () => {
    strictEqual(term.cols, 80);
    strictEqual(term.rows, 24);
  });

  it('Proposed API check', async () => {
    term = new Terminal({ allowProposedApi: false });
    throws(() => term.unicode, (error: any) => error.message === 'You must set the allowProposedApi option to true to use proposed API');
  });

  it('write', async () => {
    await writeSync('foo');
    await writeSync('bar');
    await writeSync('文');
    lineEquals(0, 'foobar文');
  });

  it('write with callback', async () => {
    let result: string | undefined;
    await new Promise<void>(r => {
      term.write('foo', () => { result = 'a'; });
      term.write('bar', () => { result += 'b'; });
      term.write('文', () => {
        result += 'c';
        r();
      });
    });
    lineEquals(0, 'foobar文');
    strictEqual(result, 'abc');
  });

  it('write - bytes (UTF8)', async () => {
    await writeSync(new Uint8Array([102, 111, 111])); // foo
    await writeSync(new Uint8Array([98, 97, 114])); // bar
    await writeSync(new Uint8Array([230, 150, 135])); // 文
    lineEquals(0, 'foobar文');
  });

  it('write - bytes (UTF8) with callback', async () => {
    let result: string | undefined;
    await new Promise<void>(r => {
      term.write(new Uint8Array([102, 111, 111]), () => { result = 'A'; }); // foo
      term.write(new Uint8Array([98, 97, 114]), () => { result += 'B'; }); // bar
      term.write(new Uint8Array([230, 150, 135]), () => { // 文
        result += 'C';
        r();
      });
    });
    lineEquals(0, 'foobar文');
    strictEqual(result, 'ABC');
  });

  it('resize after a write yield does not duplicate output or callbacks', async () => {
    await writeSync('> ');
    const callbacks: string[] = [];
    const now = performance.now;
    let time = 0;
    // Exhaust the write time budget after the echo, before the command output.
    performance.now = () => time += 20;
    try {
      await new Promise<void>(resolve => {
        const listener = term.onWriteParsed(() => {
          listener.dispose();
          term.resize(40, 10);
          resolve();
        });
        term.write('git status', () => { callbacks.push('echo'); });
        term.write('\r\nOn branch main\r\n', () => { callbacks.push('output'); });
      });
    } finally {
      performance.now = now;
    }
    lineEquals(0, '> git status');
    lineEquals(1, 'On branch main');
    deepStrictEqual(callbacks, ['echo', 'output']);
    await writeSync('> ');
    lineEquals(2, '> ');
  });

  it('writeln', async () => {
    await writelnSync('foo');
    await writelnSync('bar');
    await writelnSync('文');
    lineEquals(0, 'foo');
    lineEquals(1, 'bar');
    lineEquals(2, '文');
  });

  it('writeln with callback', async () => {
    let result: string | undefined;
    await new Promise<void>(r => {
      term.writeln('foo', () => { result = '1'; });
      term.writeln('bar', () => { result += '2'; });
      term.writeln('文', () => {
        result += '3';
        r();
      });
    });
    lineEquals(0, 'foo');
    lineEquals(1, 'bar');
    lineEquals(2, '文');
    strictEqual(result, '123');
  });

  it('writeln - bytes (UTF8)', async () => {
    await writelnSync(new Uint8Array([102, 111, 111]));
    await writelnSync(new Uint8Array([98, 97, 114]));
    await writelnSync(new Uint8Array([230, 150, 135]));
    lineEquals(0, 'foo');
    lineEquals(1, 'bar');
    lineEquals(2, '文');
  });

  it('clear', async () => {
    term = new Terminal({ rows: 5, allowProposedApi: true });
    for (let i = 0; i < 10; i++) {
      await writeSync('\n\rtest' + i);
    }
    term.clear();
    strictEqual(term.buffer.active.length, 5);
    lineEquals(0, 'test9');
    for (let i = 1; i < 5; i++) {
      lineEquals(i, '');
    }
  });

  it('clear disposes markers', async () => {
    term = new Terminal({ rows: 5, allowProposedApi: true });
    for (let i = 0; i < 10; i++) {
      await writeSync('\n\rtest' + i);
    }
    const markers = [
      term.registerMarker(1),
      term.registerMarker(2),
      term.registerMarker(3),
      term.registerMarker(4)
    ];
    let disposeCount = 0;
    for (const marker of markers) {
      marker.onDispose(() => disposeCount++);
    }
    term.clear();
    strictEqual(disposeCount, markers.length);
    for (const marker of markers) {
      strictEqual(marker.isDisposed, true);
    }
    strictEqual(term.markers.length, 0);
  });

  describe('options', () => {
    const termOptions = {
      cols: 80,
      rows: 24
    };

    beforeEach(async () => {
      term = new Terminal(termOptions);
    });
    it('get options', () => {
      const options: ITerminalOptions = term.options;
      strictEqual(options.lineHeight, 1);
      strictEqual(options.cursorWidth, 1);
    });
    it('set options', async () => {
      term.options.scrollback = 1;
      strictEqual(term.options.scrollback, 1);
      term.options= {
        fontSize: 12,
        fontFamily: 'Arial'
      };
      strictEqual(term.options.fontSize, 12);
      strictEqual(term.options.fontFamily, 'Arial');
    });
  });


  describe('loadAddon', () => {
    it('constructor', async () => {
      term = new Terminal({ cols: 5 });
      let cols = 0;
      term.loadAddon({
        activate: (t) => cols = t.cols,
        dispose: () => { }
      });
      strictEqual(cols, 5);
    });

    it('dispose (addon)', async () => {
      let disposeCalled = false;
      const addon = {
        activate: () => { },
        dispose: () => disposeCalled = true
      };
      term.loadAddon(addon);
      strictEqual(disposeCalled, false);
      addon.dispose();
      strictEqual(disposeCalled, true);
    });

    it('dispose (terminal)', async () => {
      let disposeCalled = false;
      term.loadAddon({
        activate: () => { },
        dispose: () => disposeCalled = true
      });
      strictEqual(disposeCalled, false);
      term.dispose();
      strictEqual(disposeCalled, true);
    });
  });

  describe('Events', () => {
    it('onCursorMove', async () => {
      let callCount = 0;
      term.onCursorMove(e => callCount++);
      await writeSync('foo');
      strictEqual(callCount, 1);
      await writeSync('bar');
      strictEqual(callCount, 2);
    });

    it('onData', async () => {
      const calls: string[] = [];
      term.onData(e => calls.push(e));
      await writeSync('\x1b[5n'); // DSR Status Report
      deepStrictEqual(calls, ['\x1b[0n']);
    });

    // Orca: resize flushes writes, including from a parser event.
    it('keeps a large decode buffer private through a resize and a nested terminal write', async () => {
      const other = new Terminal({ allowProposedApi: true });
      try {
        other.parser.registerCsiHandler({ final: 'm' }, () => Promise.resolve(true));
        const nested = new Promise<void>(resolve => {
          const listener = term.onBell(() => {
            listener.dispose();
            term.resize(40, 5);
            other.input('x');
            other.write('\x1b[0mB'.padEnd(17000, '\0'), resolve);
          });
        });
        await Promise.all([writeSync('\x07A'.padEnd(17000, '\0')), nested]);
        lineEquals(0, 'A');
        strictEqual(other.buffer.active.getLine(0)!.translateToString(true), 'B');
      } finally {
        other.dispose();
      }
    });

    it('does not replay a partially printed chunk after a handler throws', async () => {
      const handler = term.parser.registerCsiHandler({ final: 'm' }, () => { throw new Error('handler'); });
      term.input('x');
      throws(() => term.write('a\x1b[0m'), /handler/);
      handler.dispose();
      term.resize(40, 5);
      await writeSync('b');
      lineEquals(0, 'ab');
    });

    it('releases a discarded write once without acknowledging its partial output', async () => {
      const handler = term.parser.registerCsiHandler({ final: 'm' }, () => { throw new Error('handler'); });
      const events: string[] = [];
      const parsed = (): void => { events.push('parsed'); };
      parsed.onWriteFailure = (error: unknown) => {
        events.push(String(error));
        throw new Error('cleanup');
      };
      term.write('a\x1b[mb', parsed);
      term.write('c', () => events.push('next'));
      throws(() => term.resize(21, 5), /handler/);
      handler.dispose();
      await writeSync('d');
      lineEquals(0, 'acd');
      deepStrictEqual(events, ['Error: handler', 'next']);
    });

    it('does not acknowledge a failed writeln when the newline still parses', async () => {
      const handler = term.parser.registerCsiHandler({ final: 'm' }, () => { throw new Error('handler'); });
      let completed = false;
      term.writeln('a\x1b[mb', () => { completed = true; });
      throws(() => term.resize(21, 5), /handler/);
      handler.dispose();
      await writeSync('c');
      strictEqual(completed, false);
      strictEqual(term.buffer.active.getLine(1)!.translateToString(true), 'c');
    });

    it('keeps the completion barrier when the cursor listener throws after parsing', async () => {
      const listener = term.onCursorMove(() => {
        listener.dispose();
        throw new Error('cursor');
      });
      term.input('x');
      throws(() => term.write('a', () => term.write('b')), /cursor/);
      await writeSync('c');
      lineEquals(0, 'abc');
    });

    it('discards an incomplete UTF-8 character from a failed write', async () => {
      const handler = term.parser.registerCsiHandler({ final: 'm' }, () => { throw new Error('handler'); });
      term.input('x');
      throws(() => term.write(new Uint8Array([65, 27, 91, 109, 240, 159])), /handler/);
      handler.dispose();
      await writeSync(new Uint8Array([153, 130, 66]));
      lineEquals(0, 'AB');
    });

    it('discards a high surrogate from a failed write', async () => {
      const handler = term.parser.registerCsiHandler({ final: 'm' }, () => { throw new Error('handler'); });
      term.input('x');
      throws(() => term.write('A\x1b[m\ud83d'), /handler/);
      handler.dispose();
      await writeSync('\ude42B');
      lineEquals(0, 'A\ude42B');
    });

    it('continues on the new buffer when a line feed listener resets', async () => {
      const listener = term.onLineFeed(() => {
        listener.dispose();
        term.reset();
      });
      await writeSync('before\r\nafter');
      lineEquals(0, 'after');
    });

    it('uses the new buffer and attributes when a wrap triggers a reset', async () => {
      term.resize(5, 2);
      const listener = term.onScroll(() => {
        listener.dispose();
        term.reset();
      });
      await writeSync('\x1b[31m\x1b[2;1H12345after');
      lineEquals(0, 'after');
      strictEqual(term.buffer.active.getLine(0)!.getCell(0)!.getFgColor(), -1);
    });

    it('keeps each character once when a line feed listener resizes during a write', async () => {
      term.resize(20, 8);
      const listener = term.onLineFeed(() => {
        listener.dispose();
        term.resize(5, 8);
      });
      await writeSync('test\r\nabcdefghij');
      lineEquals(0, 'test');
      lineEquals(1, 'abcde');
      lineEquals(2, 'fghij');
    });

    it('wraps the rest of the write at the new width after a scroll listener resizes', async () => {
      term.resize(10, 2);
      await writeSync('\x1b[2;10H.');
      const listener = term.onScroll(() => {
        listener.dispose();
        term.resize(4, 2);
      });
      await writeSync('abcdefgh');
      lineEquals(2, 'abcd');
      lineEquals(3, 'efgh');
    });

    it('onLineFeed', async () => {
      let callCount = 0;
      term.onLineFeed(() => callCount++);
      await writelnSync('foo');
      strictEqual(callCount, 1);
      await writelnSync('bar');
      strictEqual(callCount, 2);
    });

    it('onRender', async () => {
      const calls: { start: number, end: number }[] = [];
      term.onRender(e => calls.push(e));
      await writeSync('foo');
      deepStrictEqual(calls, [{ start: 0, end: 0 }]);
      await writeSync('\n\nbar');
      deepStrictEqual(calls, [{ start: 0, end: 0 }, { start: 0, end: 2 }]);
    });

    it('onScroll', async () => {
      term = new Terminal({ rows: 5 });
      const calls: number[] = [];
      term.onScroll(e => calls.push(e));
      for (let i = 0; i < 4; i++) {
        await writelnSync('foo');
      }
      deepStrictEqual(calls, []);
      await writelnSync('bar');
      deepStrictEqual(calls, [1]);
      await writelnSync('baz');
      deepStrictEqual(calls, [1, 2]);
    });

    it('onResize', async () => {
      const calls: [number, number][] = [];
      term.onResize(e => calls.push([e.cols, e.rows]));
      deepStrictEqual(calls, []);
      term.resize(10, 5);
      deepStrictEqual(calls, [[10, 5]]);
      term.resize(20, 15);
      deepStrictEqual(calls, [[10, 5], [20, 15]]);
    });

    it('onTitleChange', async () => {
      const calls: string[] = [];
      term.onTitleChange(e => calls.push(e));
      deepStrictEqual(calls, []);
      await writeSync('\x1b]2;foo\x9c');
      deepStrictEqual(calls, ['foo']);
    });

    it('onBell', async () => {
      const calls: boolean[] = [];
      term.onBell(() => calls.push(true));
      deepStrictEqual(calls, []);
      await writeSync('\x07');
      deepStrictEqual(calls, [true]);
    });
  });

  describe('buffer', () => {
    // Orca: PowerShell positions input absolutely after a wrapped progress update.
    it('keeps ConPTY input on the prompt after widening at a carriage return', async () => {
      term = new Terminal({ rows: 10, cols: 5, windowsPty: { backend: 'conpty', buildNumber: 26100 }, allowProposedApi: true });
      await writeSync('XXXXXXX\r'.repeat(3) + 'end\r');
      term.resize(12, 10);
      strictEqual(term.buffer.active.cursorY, 1);
      strictEqual(term.buffer.active.cursorX, 3);
      await writeSync('ok\r\ndone\r\nPS> \x1b[4;5Hcmd');
      lineEquals(2, 'done');
      lineEquals(3, 'PS> cmd');
    });

    it('keeps the ConPTY cursor before the part of a progress update that still wraps', async () => {
      term = new Terminal({ rows: 10, cols: 5, windowsPty: { backend: 'conpty', buildNumber: 26100 }, allowProposedApi: true });
      await writeSync('XXXXXXX\r'.repeat(3) + 'end\r');
      term.resize(8, 10);
      strictEqual(term.buffer.active.cursorY, 1);
      strictEqual(term.buffer.active.cursorX, 7);
    });

    it('stops following ConPTY progress when an editor repaints and restores the same cursor', async () => {
      term = new Terminal({ rows: 10, cols: 5, windowsPty: { backend: 'conpty', buildNumber: 26100 }, allowProposedApi: true });
      await writeSync('XXXXXXX\r'.repeat(3) + 'end\r');
      term.resize(8, 10);
      await writeSync('\x1b[Habcdefghijklmnopqr\x1b[2;8H');
      term.resize(12, 10);
      deepStrictEqual([term.buffer.active.cursorY, term.buffer.active.cursorX], [1, 7]);
      await writeSync('\x1b[2;8HZ');
      lineEquals(1, 'ijklmnoZ');
    });

    it('forgets the discarded ConPTY suffix when clear retains the cursor row', async () => {
      term = new Terminal({ rows: 10, cols: 5, windowsPty: { backend: 'conpty', buildNumber: 26100 }, allowProposedApi: true });
      await writeSync('XXXXXXX\r'.repeat(3) + 'end\r');
      term.resize(8, 10);
      term.clear();
      term.resize(12, 10);
      strictEqual(term.buffer.active.cursorX, 7);
      await writeSync('Z');
      lineEquals(0, 'XXXXXXXZ');
    });

    it('leaves the ConPTY cursor in place after a horizontal scroll', async () => {
      term = new Terminal({ rows: 10, cols: 5, windowsPty: { backend: 'conpty', buildNumber: 26100 }, allowProposedApi: true });
      await writeSync('XXXXXXX\r'.repeat(3) + 'end\r');
      term.resize(12, 10);
      await writeSync('\x1b[1 A');
      term.resize(14, 10);
      strictEqual(term.buffer.active.cursorX, 3);
    });

    it('restores the original ConPTY cell after it temporarily falls above the viewport', async () => {
      term = new Terminal({ rows: 4, cols: 10, windowsPty: { backend: 'conpty', buildNumber: 26100 }, allowProposedApi: true });
      await writeSync('123456789ABCDEFGHIJK\r');
      for (const cols of [13, 2, 13]) {
        term.resize(cols, 4);
      }
      await writeSync('Z');
      lineEquals(0, '123456789AZCD');
      lineEquals(1, 'EFGHIJK');
    });

    it('keeps ConPTY history above a repaint from the top of the screen', async () => {
      term = new Terminal({ rows: 6, cols: 5, windowsPty: { backend: 'conpty', buildNumber: 26100 }, allowProposedApi: true });
      await writeSync('l1\r\nl2\r\nl3\r\nl4\r\n' + 'XXXXXXX\r'.repeat(3) + 'end\r');
      term.resize(12, 6);
      await writeSync('\x1b[Hl3\r\nl4');
      strictEqual(term.buffer.active.baseY, 2);
      ['l1', 'l2', 'l3', 'l4'].forEach((text, i) => lineEquals(i, text));
    });

    it('retains the middle of a ConPTY progress line when earlier lines wrap', async () => {
      term = new Terminal({ rows: 6, cols: 10, windowsPty: { backend: 'conpty', buildNumber: 26100 }, allowProposedApi: true });
      await writeSync('line-one1\r\nline-two2\r\nline-thr3\r\nABCDEFGHIJKLMNOPQRS\r');
      const b = term.buffer.active;
      for (const [cols, base] of [[12, 0], [8, 3], [12, 1], [8, 3], [12, 1]]) {
        term.resize(cols, 6);
        const expected = cols === 8
          ? ['line-one', '1', 'line-two', '2', 'line-thr', '3', 'ABCDEFGH', 'IJKLMNOP', 'QRS']
          : ['line-one1', 'line-two2', 'line-thr3', 'ABCDEFGHIJKL', 'MNOPQRS', ''];
        if (base === 1) {
          expected.push('');
        }
        deepStrictEqual(Array.from({ length: b.length }, (_, i) => b.getLine(i)!.translateToString(true)), expected);
        deepStrictEqual([b.baseY, b.viewportY, b.cursorY, b.cursorX], cols === 8 ? [3, 3, 4, 2] : [base, base, 3 - base, 10]);
      }
    });

    it('retains the ConPTY tail when earlier rows wrap before the progress line does', async () => {
      term = new Terminal({ rows: 4, cols: 10, windowsPty: { backend: 'conpty', buildNumber: 26100 }, allowProposedApi: true });
      await writeSync('line-one1\r\nline-two2\r\nline-thr3\r\nABCDEF\r');
      const b = term.buffer.active;
      for (const [cols, row] of [[8, 3], [5, 2], [8, 2], [5, 2], [8, 2]]) {
        term.resize(cols, 4);
        const lines = Array.from({ length: b.length }, (_, i) => b.getLine(i)!.translateToString(true));
        strictEqual(lines.join(''), 'line-one1line-two2line-thr3ABCDEF');
        deepStrictEqual([b.cursorY, b.cursorX], [row, 0]);
      }
    });

    it('uses the blank row below ConPTY output before scrolling on repeated resizes', async () => {
      term = new Terminal({ rows: 6, cols: 110, windowsPty: { backend: 'conpty', buildNumber: 26100 }, allowProposedApi: true });
      const progress = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(6);
      await writeSync('line-one1\r\nline-two2\r\nline-thr3\r\n' + progress + '\r');
      const b = term.buffer.active;
      for (const cols of [45, 60, 45, 60]) {
        term.resize(cols, 6);
        const lines = Array.from({ length: b.length }, (_, i) => b.getLine(i)!.translateToString(true));
        strictEqual(lines.join(''), 'line-one1line-two2line-thr3' + progress);
        deepStrictEqual([b.length, b.baseY, b.viewportY, b.cursorY, b.cursorX], cols === 45 ? [7, 1, 1, 4, 20] : [7, 1, 1, 3, 50]);
      }
    });

    it('keeps ConPTY progress on screen when every width fits', async () => {
      term = new Terminal({ rows: 6, cols: 45, windowsPty: { backend: 'conpty', buildNumber: 26100 }, allowProposedApi: true });
      const progress = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(6);
      await writeSync('first\r\nsecond\r\n' + progress + '\r');
      const b = term.buffer.active;
      for (const [cols, row, column] of [[110, 3, 25], [45, 5, 0], [60, 4, 15], [45, 5, 0], [60, 4, 15]]) {
        term.resize(cols, 6);
        const lines = Array.from({ length: b.length }, (_, i) => b.getLine(i)!.translateToString(true));
        strictEqual(lines.join(''), 'firstsecond' + progress);
        deepStrictEqual([b.length, b.baseY, b.viewportY, b.cursorY, b.cursorX], [6, 0, 0, row, column]);
      }
    });

    it('cursorX, cursorY', async () => {
      term = new Terminal({ rows: 5, cols: 5, allowProposedApi: true });
      strictEqual(term.buffer.active.cursorX, 0);
      strictEqual(term.buffer.active.cursorY, 0);
      await writeSync('foo');
      strictEqual(term.buffer.active.cursorX, 3);
      strictEqual(term.buffer.active.cursorY, 0);
      await writeSync('\n');
      strictEqual(term.buffer.active.cursorX, 3);
      strictEqual(term.buffer.active.cursorY, 1);
      await writeSync('\r');
      strictEqual(term.buffer.active.cursorX, 0);
      strictEqual(term.buffer.active.cursorY, 1);
      await writeSync('abcde');
      strictEqual(term.buffer.active.cursorX, 5);
      strictEqual(term.buffer.active.cursorY, 1);
      await writeSync('\n\r\n\n\n\n\n');
      strictEqual(term.buffer.active.cursorX, 0);
      strictEqual(term.buffer.active.cursorY, 4);
    });

    it('viewportY', async () => {
      term = new Terminal({ rows: 5, allowProposedApi: true });
      strictEqual(term.buffer.active.viewportY, 0);
      await writeSync('\n\n\n\n');
      strictEqual(term.buffer.active.viewportY, 0);
      await writeSync('\n');
      strictEqual(term.buffer.active.viewportY, 1);
      await writeSync('\n\n\n\n');
      strictEqual(term.buffer.active.viewportY, 5);
      term.scrollLines(-1);
      strictEqual(term.buffer.active.viewportY, 4);
      term.scrollToTop();
      strictEqual(term.buffer.active.viewportY, 0);
    });

    it('baseY', async () => {
      term = new Terminal({ rows: 5, allowProposedApi: true });
      strictEqual(term.buffer.active.baseY, 0);
      await writeSync('\n\n\n\n');
      strictEqual(term.buffer.active.baseY, 0);
      await writeSync('\n');
      strictEqual(term.buffer.active.baseY, 1);
      await writeSync('\n\n\n\n');
      strictEqual(term.buffer.active.baseY, 5);
      term.scrollLines(-1);
      strictEqual(term.buffer.active.baseY, 5);
      term.scrollToTop();
      strictEqual(term.buffer.active.baseY, 5);
    });

    it('length', async () => {
      term = new Terminal({ rows: 5, allowProposedApi: true });
      strictEqual(term.buffer.active.length, 5);
      await writeSync('\n\n\n\n');
      strictEqual(term.buffer.active.length, 5);
      await writeSync('\n');
      strictEqual(term.buffer.active.length, 6);
      await writeSync('\n\n\n\n');
      strictEqual(term.buffer.active.length, 10);
    });

    describe('getLine', () => {
      it('invalid index', async () => {
        term = new Terminal({ rows: 5, allowProposedApi: true });
        strictEqual(term.buffer.active.getLine(-1), undefined);
        strictEqual(term.buffer.active.getLine(5), undefined);
      });

      it('isWrapped', async () => {
        term = new Terminal({ cols: 5, allowProposedApi: true });
        strictEqual(term.buffer.active.getLine(0)!.isWrapped, false);
        strictEqual(term.buffer.active.getLine(1)!.isWrapped, false);
        await writeSync('abcde');
        strictEqual(term.buffer.active.getLine(0)!.isWrapped, false);
        strictEqual(term.buffer.active.getLine(1)!.isWrapped, false);
        await writeSync('f');
        strictEqual(term.buffer.active.getLine(0)!.isWrapped, false);
        strictEqual(term.buffer.active.getLine(1)!.isWrapped, true);
      });

      it('translateToString', async () => {
        term = new Terminal({ cols: 5, allowProposedApi: true });
        strictEqual(term.buffer.active.getLine(0)!.translateToString(), '     ');
        strictEqual(term.buffer.active.getLine(0)!.translateToString(true), '');
        await writeSync('foo');
        strictEqual(term.buffer.active.getLine(0)!.translateToString(), 'foo  ');
        strictEqual(term.buffer.active.getLine(0)!.translateToString(true), 'foo');
        await writeSync('bar');
        strictEqual(term.buffer.active.getLine(0)!.translateToString(), 'fooba');
        strictEqual(term.buffer.active.getLine(0)!.translateToString(true), 'fooba');
        strictEqual(term.buffer.active.getLine(1)!.translateToString(true), 'r');
        strictEqual(term.buffer.active.getLine(0)!.translateToString(false, 1), 'ooba');
        strictEqual(term.buffer.active.getLine(0)!.translateToString(false, 1, 3), 'oo');
      });

      it('getCell', async () => {
        term = new Terminal({ cols: 5, allowProposedApi: true });
        strictEqual(term.buffer.active.getLine(0)!.getCell(-1), undefined);
        strictEqual(term.buffer.active.getLine(0)!.getCell(5), undefined);
        strictEqual(term.buffer.active.getLine(0)!.getCell(0)!.getChars(), '');
        strictEqual(term.buffer.active.getLine(0)!.getCell(0)!.getWidth(), 1);
        await writeSync('a文');
        strictEqual(term.buffer.active.getLine(0)!.getCell(0)!.getChars(), 'a');
        strictEqual(term.buffer.active.getLine(0)!.getCell(0)!.getWidth(), 1);
        strictEqual(term.buffer.active.getLine(0)!.getCell(1)!.getChars(), '文');
        strictEqual(term.buffer.active.getLine(0)!.getCell(1)!.getWidth(), 2);
        strictEqual(term.buffer.active.getLine(0)!.getCell(2)!.getChars(), '');
        strictEqual(term.buffer.active.getLine(0)!.getCell(2)!.getWidth(), 0);
      });
    });

    it('active, normal, alternate', async () => {
      term = new Terminal({ cols: 5, allowProposedApi: true });
      strictEqual(term.buffer.active.type, 'normal');
      strictEqual(term.buffer.normal.type, 'normal');
      strictEqual(term.buffer.alternate.type, 'alternate');

      await writeSync('norm ');
      strictEqual(term.buffer.active.getLine(0)!.translateToString(), 'norm ');
      strictEqual(term.buffer.normal.getLine(0)!.translateToString(), 'norm ');
      strictEqual(term.buffer.alternate.getLine(0), undefined);

      await writeSync('\x1b[?47h\r'); // use alternate screen buffer
      strictEqual(term.buffer.active.type, 'alternate');
      strictEqual(term.buffer.normal.type, 'normal');
      strictEqual(term.buffer.alternate.type, 'alternate');

      strictEqual(term.buffer.active.getLine(0)!.translateToString(), '     ');
      await writeSync('alt  ');
      strictEqual(term.buffer.active.getLine(0)!.translateToString(), 'alt  ');
      strictEqual(term.buffer.normal.getLine(0)!.translateToString(), 'norm ');
      strictEqual(term.buffer.alternate.getLine(0)!.translateToString(), 'alt  ');

      await writeSync('\x1b[?47l\r'); // use normal screen buffer
      strictEqual(term.buffer.active.type, 'normal');
      strictEqual(term.buffer.normal.type, 'normal');
      strictEqual(term.buffer.alternate.type, 'alternate');

      strictEqual(term.buffer.active.getLine(0)!.translateToString(), 'norm ');
      strictEqual(term.buffer.normal.getLine(0)!.translateToString(), 'norm ');
      strictEqual(term.buffer.alternate.getLine(0), undefined);
    });

    it('registerMarker on alternate buffer', async () => {
      term = new Terminal({ cols: 5, allowProposedApi: true });
      await writeSync('\x1b[?47h');
      const marker = term.registerMarker(0);
      strictEqual(term.buffer.active.type, 'alternate');
      strictEqual(term.markers.length, 1);
      strictEqual(term.markers[0], marker);
    });
  });

  describe('modes', () => {
    it('defaults', () => {
      deepStrictEqual(term.modes, {
        applicationCursorKeysMode: false,
        applicationKeypadMode: false,
        bracketedPasteMode: false,
        insertMode: false,
        mouseTrackingMode: 'none',
        originMode: false,
        reverseWraparoundMode: false,
        sendFocusMode: false,
        showCursor: true,
        synchronizedOutputMode: false,
        win32InputMode: false,
        wraparoundMode: true
      });
    });
    it('applicationCursorKeysMode', async () => {
      await writeSync('\x1b[?1h');
      strictEqual(term.modes.applicationCursorKeysMode, true);
      await writeSync('\x1b[?1l');
      strictEqual(term.modes.applicationCursorKeysMode, false);
    });
    it('applicationKeypadMode', async () => {
      await writeSync('\x1b[?66h');
      strictEqual(term.modes.applicationKeypadMode, true);
      await writeSync('\x1b[?66l');
      strictEqual(term.modes.applicationKeypadMode, false);
    });
    it('bracketedPasteMode', async () => {
      await writeSync('\x1b[?2004h');
      strictEqual(term.modes.bracketedPasteMode, true);
      await writeSync('\x1b[?2004l');
      strictEqual(term.modes.bracketedPasteMode, false);
    });
    it('insertMode', async () => {
      await writeSync('\x1b[4h');
      strictEqual(term.modes.insertMode, true);
      await writeSync('\x1b[4l');
      strictEqual(term.modes.insertMode, false);
    });
    it('mouseTrackingMode', async () => {
      await writeSync('\x1b[?9h');
      strictEqual(term.modes.mouseTrackingMode, 'x10');
      await writeSync('\x1b[?9l');
      strictEqual(term.modes.mouseTrackingMode, 'none');
      await writeSync('\x1b[?1000h');
      strictEqual(term.modes.mouseTrackingMode, 'vt200');
      await writeSync('\x1b[?1000l');
      strictEqual(term.modes.mouseTrackingMode, 'none');
      await writeSync('\x1b[?1002h');
      strictEqual(term.modes.mouseTrackingMode, 'drag');
      await writeSync('\x1b[?1002l');
      strictEqual(term.modes.mouseTrackingMode, 'none');
      await writeSync('\x1b[?1003h');
      strictEqual(term.modes.mouseTrackingMode, 'any');
      await writeSync('\x1b[?1003l');
      strictEqual(term.modes.mouseTrackingMode, 'none');
    });
    it('originMode', async () => {
      await writeSync('\x1b[?6h');
      strictEqual(term.modes.originMode, true);
      await writeSync('\x1b[?6l');
      strictEqual(term.modes.originMode, false);
    });
    it('reverseWraparoundMode', async () => {
      await writeSync('\x1b[?45h');
      strictEqual(term.modes.reverseWraparoundMode, true);
      await writeSync('\x1b[?45l');
      strictEqual(term.modes.reverseWraparoundMode, false);
    });
    it('sendFocusMode', async () => {
      await writeSync('\x1b[?1004h');
      strictEqual(term.modes.sendFocusMode, true);
      await writeSync('\x1b[?1004l');
      strictEqual(term.modes.sendFocusMode, false);
    });
    it('wraparoundMode', async () => {
      await writeSync('\x1b[?7h');
      strictEqual(term.modes.wraparoundMode, true);
      await writeSync('\x1b[?7l');
      strictEqual(term.modes.wraparoundMode, false);
    });
  });

  it('dispose', async () => {
    term.dispose();
    strictEqual((term as any)._core._store.isDisposed, true);
  });
});

function writeSync(text: string | Uint8Array): Promise<void> {
  return new Promise<void>(r => term.write(text, r));
}

function writelnSync(text: string | Uint8Array): Promise<void> {
  return new Promise<void>(r => term.writeln(text, r));
}

function lineEquals(index: number, text: string): void {
  strictEqual(term.buffer.active.getLine(index)!.translateToString(true), text);
}
