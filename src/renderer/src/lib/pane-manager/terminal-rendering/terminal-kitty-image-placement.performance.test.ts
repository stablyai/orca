// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { ImageAddon } from '@xterm/addon-image'
import { buildInlineImageAddonOptions } from './terminal-inline-image-options'

// Guards PR #47465: every scroll step decoded each Kitty image again while the parser waited.

const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

class CountedBitmap {
  static open = 0
  private closed = false

  constructor(
    readonly width: number,
    readonly height: number
  ) {
    CountedBitmap.open++
  }

  close(): void {
    if (!this.closed) {
      CountedBitmap.open--
    }
    this.closed = true
  }
}

afterEach(() => vi.unstubAllGlobals())

function write(terminal: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => terminal.write(data, resolve))
}

it('decodes a moved Kitty image once and releases its pixels on delete', async () => {
  const decode = vi.fn(async () => new CountedBitmap(1, 1))
  vi.stubGlobal('ImageBitmap', CountedBitmap)
  vi.stubGlobal('createImageBitmap', decode)
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      constructor(
        readonly width: number,
        readonly height: number
      ) {}
      getContext = () => ({ drawImage: () => {} })
      transferToImageBitmap = () => new CountedBitmap(this.width, this.height)
    }
  )
  const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  terminal.loadAddon(new ImageAddon(buildInlineImageAddonOptions()))
  const ids = [1, 2, 3]
  await write(
    terminal,
    ids.map((id) => `\x1b_Ga=T,f=100,i=${id},c=4,r=2,C=1,q=2;${PNG_1X1}\x1b\\`).join('')
  )
  const scrollStep = (row: number): string =>
    `\x1b[?2026h${ids
      .map(
        (id) =>
          `\x1b[${row};${id * 5}H\x1b_Ga=d,d=i,i=${id},q=2\x1b\\\x1b_Ga=p,i=${id},c=4,r=2,C=1,q=2\x1b\\`
      )
      .join('')}\x1b[?2026l`

  await write(terminal, scrollStep(1))
  expect(decode).toHaveBeenCalledTimes(6)

  for (let step = 0; step < 40; step++) {
    await write(terminal, scrollStep(1 + (step % 20)))
  }
  expect(decode).toHaveBeenCalledTimes(6)
  // One decoded image and one placement per id.
  expect(CountedBitmap.open).toBe(6)

  await write(terminal, ids.map((id) => `\x1b_Ga=d,d=I,i=${id},q=2\x1b\\`).join(''))
  expect(CountedBitmap.open).toBe(0)
  terminal.dispose()
})
