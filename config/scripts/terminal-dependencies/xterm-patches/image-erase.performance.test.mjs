import { ImageAddon } from '@xterm/addon-image'
import { Terminal } from '@xterm/xterm'
import { expect, it, vi } from 'vitest'

it('skips image row scans on empty display erases and resumes after placement', async () => {
  const terminal = new Terminal({ rows: 50, allowProposedApi: true })
  const addon = new ImageAddon()
  terminal.loadAddon(addon)
  const storage = addon._storage
  const write = (data) => new Promise((resolve) => terminal.write(data, resolve))
  const clear = '\x1b[H\x1b[2J\x1b[H\x1b[J'
  vi.stubGlobal('window', globalThis)
  try {
    const rows = vi.spyOn(storage._placedRows, 'get')
    await write(clear)
    expect(rows).not.toHaveBeenCalled()

    storage.addImage({ width: 8, height: 8 }, { scrolling: true, outlivesText: true, zIndex: 0 })
    expect(storage._images.size).toBe(1)
    await write('\x1b[H\x1b[J')
    expect(storage._images.size).toBe(0)

    rows.mockClear()
    await write(`${clear}ok`)
    expect(rows).not.toHaveBeenCalled()
    expect(terminal.buffer.active.getLine(0).translateToString(true)).toBe('ok')
  } finally {
    terminal.dispose()
    vi.unstubAllGlobals()
  }
})
