/**
 * Orca: text that only needs its cells written, and scrollback packed after bulk output.
 * @license MIT
 */
import { assert } from 'chai';
import { vi } from 'vitest';
import { InputHandler } from './InputHandler';
import type { BufferLine } from './buffer/BufferLine';
import { CellData } from './buffer/CellData';
import { UnicodeV6 } from './input/UnicodeV6';
import { BufferService } from './services/BufferService';
import { CharsetService } from './services/CharsetService';
import { UnicodeService } from './services/UnicodeService';
import { MockCoreService, MockLogService, MockMouseStateService, MockOptionsService, MockOscLinkService } from './TestUtils.test';

function createTerminal(cols: number, rows: number, options: { scrollback?: number, screenReaderMode?: boolean }): { service: BufferService, write: (data: string) => void } {
  const optionsService = new MockOptionsService(options);
  const service = new BufferService(optionsService, new MockLogService());
  service.resize(cols, rows);
  const unicodeService = new UnicodeService();
  unicodeService.register(new UnicodeV6());
  const handler = new InputHandler(service, new CharsetService(), new MockCoreService(), new MockLogService(), optionsService, new MockOscLinkService(), new MockMouseStateService(), unicodeService);
  return { service, write: data => void handler.parse(data) };
}

function dump({ buffer }: BufferService): string[] {
  const cell = new CellData();
  const rows = [`cursor ${buffer.x},${buffer.y}`];
  for (let y = 0; y < buffer.lines.length; y++) {
    const line = buffer.lines.get(y)!;
    let row = line.isWrapped ? 'wrapped' : '';
    for (let x = 0; x < line.length; x++) {
      line.loadCell(x, cell);
      row += ` ${cell.getChars()}:${cell.getWidth()}:${cell.fg}:${cell.bg}`;
    }
    rows.push(row);
  }
  return rows;
}

describe('plain text', () => {
  it('gives the same cells as printing one character at a time', () => {
    const pieces = ['hello world', '~', 'x'.repeat(17), '日本語', '한', 'e\u0301', '\u0301', '\u00ad', '─│é', '👍', '\x7f', '\x1b[31m', '\x1b[1;44m', '\x1b[4m', '\x1b[0m', '\x1b[3G', '\x1b[?7l', '\x1b[?7h', '\x1b[K', '\r\n', '\b'];
    let seed = 1;
    const random = (n: number): number => (seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF) % 65521 % n;
    for (let round = 0; round < 60; round++) {
      const cols = 2 + random(24);
      const plain = createTerminal(cols, 6, {});
      // Screen readers need every character, which turns the plain path off.
      const single = createTerminal(cols, 6, { screenReaderMode: true });
      for (let i = 0; i < 12; i++) {
        const data = Array.from({ length: 1 + random(12) }, () => pieces[random(pieces.length)]).join('');
        plain.write(data);
        single.write(data);
        assert.deepEqual(dump(plain.service), dump(single.service), JSON.stringify(data));
      }
    }
  });

  it('packs every scrollback row once bulk output stops, with its text intact', () => {
    vi.useFakeTimers();
    try {
      const { service, write } = createTerminal(20, 5, { scrollback: 2000 });
      for (let i = 0; i < 5000; i++) {
        write(`row ${i}\r\n`);
      }
      const { buffer } = service;
      const isPacked = (y: number): boolean => (buffer.lines.get(y) as BufferLine)._data.length === 0;
      assert.equal(buffer.ybase, 2000);
      // Headless terminals compact at once.
      assert.equal(isPacked(buffer.ybase - 1), __HEADLESS_FAST_PATH__);
      service.resize(30, 8);
      service.resize(20, 5);
      vi.advanceTimersByTime(1000);
      for (let y = 0; y < buffer.ybase; y++) {
        assert.isTrue(isPacked(y), `row ${y}`);
        assert.equal(buffer.lines.get(y)!.translateToString(true), `row ${2996 + y}`);
      }
      assert.equal(vi.getTimerCount(), 0);
    } finally {
      vi.useRealTimers();
    }
  });
});
