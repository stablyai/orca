import { describe, expect, it } from 'vitest'
import {
  createRendererParityTerminal,
  cursorPosition,
  SNAPSHOT_REPLAY_PREAMBLE_ALT,
  SNAPSHOT_REPLAY_PREAMBLE_NORMAL,
  visibleRows,
  writeToTerminal
} from '../../../shared/terminal/replay/testing/terminal-restore-parity-fixture'
import { buildHeadlessTerminalSnapshot } from './headless-emulator-snapshot'

// Clear every stop, then set one every 4 columns, as a TUI or `tabs -4` does.
const TABS_EVERY_4 = `\x1b[3g${[1, 5, 9, 13, 17].map((col) => `\x1b[1;${col}H\x1bH`).join('')}`

describe('alternate-screen frame restore', () => {
  it('keeps a TUI’s own tab stops when the repaint skips the frame', async () => {
    const source = createRendererParityTerminal({ cols: 20, rows: 5 })
    await writeToTerminal(source.terminal, `$ top\r\n\x1b[?1049h${TABS_EVERY_4}\x1b[2;3H`)
    const snapshot = buildHeadlessTerminalSnapshot(
      source.terminal,
      source.serializeAddon,
      null,
      null,
      [],
      ''
    )
    expect(snapshot.frameRestoreAnsi).toBeDefined()

    // Replay as a reattach that lets the TUI repaint after SIGWINCH: history, then only the frame state.
    const restored = createRendererParityTerminal({ cols: 20, rows: 5 })
    await writeToTerminal(
      restored.terminal,
      `${SNAPSHOT_REPLAY_PREAMBLE_NORMAL}${snapshot.scrollbackAnsi ?? ''}${SNAPSHOT_REPLAY_PREAMBLE_ALT}${snapshot.frameRestoreAnsi}`
    )
    expect(cursorPosition(restored.terminal)).toEqual(cursorPosition(source.terminal))

    for (const target of [source, restored]) {
      await writeToTerminal(target.terminal, 'a\tb\tc')
    }
    expect(visibleRows(source.terminal)[1]).toBe('  a b   c')
    expect(visibleRows(restored.terminal)).toEqual(visibleRows(source.terminal))
    expect(cursorPosition(restored.terminal)).toEqual(cursorPosition(source.terminal))
  })
})
