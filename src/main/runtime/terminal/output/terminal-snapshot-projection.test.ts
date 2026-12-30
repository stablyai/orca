import { expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { readWholeAgentInputLine } from './terminal-snapshot-projection'

it('keeps the indentation of code typed on an agent input line', async () => {
  const emulator = new HeadlessEmulator({ cols: 40, rows: 8, scrollback: 0 })
  try {
    const rule = '─'.repeat(40)
    await emulator.write(`${rule}❯ if ready:\r\n      dock()\r\n${rule}\x1b[3;13H`)
    const context = emulator.getCursorLineContext()
    expect(readWholeAgentInputLine(context, 'claude')).toBe('if ready:\n    dock()')
  } finally {
    emulator.dispose()
  }
})

it('preserves leading indentation on the first line of a pasted Claude block', async () => {
  const emulator = new HeadlessEmulator({ cols: 40, rows: 8, scrollback: 0 })
  try {
    const rule = '─'.repeat(40)
    await emulator.write(`${rule}❯     if ready:\r\n          dock()\r\n${rule}\x1b[3;17H`)
    const context = emulator.getCursorLineContext()
    expect(readWholeAgentInputLine(context, 'claude')).toBe('    if ready:\n        dock()')
  } finally {
    emulator.dispose()
  }
})
