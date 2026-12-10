// Guards #62441: periodic checkpoints replay output.log on orcad's event loop, and every
// logged resize reflows the full restore scrollback.
import { describe, expect, it } from 'vitest'
import { ColdRestoreReplayWriter } from './cold-restore-replay-writer'
import { DurableHistoryReplayEmulator } from './durable-history-replay-emulator'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '../../../../shared/terminal/replay/terminal-scrollback-policy'

function scrollbackRows(count: number, cols: number): string {
  let output = ''
  for (let row = 0; row < count; row += 1) {
    output += `\x1b[3${row % 8}m${'x'.repeat(cols - 8)} ${row}\x1b[0m\r\n`
  }
  return output
}

describe('ColdRestoreReplayWriter', () => {
  it('yields to the event loop while replaying a run of resizes over full scrollback', async () => {
    const emulator = new DurableHistoryReplayEmulator({
      cols: 200,
      rows: 50,
      scrollback: DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT
    })
    const replay = new ColdRestoreReplayWriter(emulator)
    try {
      expect(
        await replay.write(scrollbackRows(DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT, 200))
      ).toBe(true)
      // Far below the 1024-operation budget, yet each one reflows thousands of wrapped rows.
      let loopTurns = 0
      const ticker = setInterval(() => {
        loopTurns += 1
      }, 0)
      try {
        for (let index = 0; index < 200; index += 1) {
          await replay.resize(index % 2 === 0 ? 120 : 200, 50)
        }
      } finally {
        clearInterval(ticker)
      }
      expect(loopTurns).toBeGreaterThan(0)
      expect(emulator.getAppliedSize()).toEqual({ cols: 200, rows: 50 })
    } finally {
      emulator.dispose()
    }
  })
})
