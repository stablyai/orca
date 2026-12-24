import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import { PredictiveEchoEngine } from '../../../../../../shared/terminal/predictive-echo/engine'
import { createXtermGridSnapshot } from './xterm-grid-snapshot'

function writeXterm(terminal: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => {
    terminal.write(data, resolve)
  })
}

describe('createXtermGridSnapshot + PredictiveEchoEngine', () => {
  it('reconciles real xterm shell bursts and suppresses alt-screen and silent prompts', async () => {
    const terminal = new Terminal({ cols: 40, rows: 10, allowProposedApi: true })
    try {
      const snapshot = createXtermGridSnapshot(terminal)
      const engine = new PredictiveEchoEngine({ mode: 'auto' })

      await writeXterm(terminal, '$ ')
      expect(engine.onUserInput({ data: 'l', now: 0 }, snapshot).visible).toBe(false)
      expect(engine.onUserInput({ data: 's', now: 15 }, snapshot).visible).toBe(false)

      await writeXterm(terminal, 'l')
      const afterL = engine.reconcile(snapshot, 140)
      expect(afterL.visible).toBe(true)
      expect(afterL.cells).toEqual([{ row: 0, col: 3, char: 's', kind: 'char' }])
      expect(afterL.cursorCol).toBe(4)

      await writeXterm(terminal, 's')
      expect(engine.reconcile(snapshot, 170).visible).toBe(false)

      // Alt-screen switch invalidates confirmed idle state.
      await writeXterm(terminal, '\x1b[?1049h$ ')
      expect(engine.onUserInput({ data: 'x', now: 200 }, snapshot).visible).toBe(false)

      // Return to normal buffer with silent password prompt: never echoes, never predicts.
      await writeXterm(terminal, '\x1b[?1049l\r\nPassword: ')
      engine.onUserInput({ data: 'p', now: 300 }, snapshot)
      engine.onUserInput({ data: 'w', now: 320 }, snapshot)
      await writeXterm(terminal, '')
      expect(engine.reconcile(snapshot, 450).visible).toBe(false)
    } finally {
      terminal.dispose()
    }
  })

  it('supports inverse-caret TUI composers under DECTCEM ?25l while rejecting hidden-cursor modals', async () => {
    const terminal = new Terminal({ cols: 40, rows: 10, allowProposedApi: true })
    try {
      const snapshot = createXtermGridSnapshot(terminal)
      const engine = new PredictiveEchoEngine({ mode: 'always' })

      // Hidden hardware cursor with NO inverse cell at cursor -> suppressed.
      await writeXterm(terminal, '\x1b[?25lMenu: ')
      expect(snapshot.showCursor).toBe(false)
      expect(engine.onUserInput({ data: 'a', now: 0 }, snapshot).visible).toBe(false)
      expect(engine.hasPendingPredictions()).toBe(false)

      // Hidden hardware cursor WITH inverse caret cell at (cursorX, cursorY) -> supported.
      await writeXterm(terminal, '\r\n\u276f \x1b[7m \x1b[0m\x1b[D')
      expect(snapshot.showCursor).toBe(true)
      expect(engine.onUserInput({ data: 'h', now: 100 }, snapshot).visible).toBe(false)
      await writeXterm(terminal, 'h\x1b[7m \x1b[0m\x1b[D')
      engine.reconcile(snapshot, 220)
      const predicted = engine.onUserInput({ data: 'i', now: 240 }, snapshot)
      expect(predicted.visible).toBe(true)
      expect(predicted.cells).toEqual([{ row: 1, col: 3, char: 'i', kind: 'char' }])

      // Split DEC 2026 sync frame: chunk 1 hides cursor while synchronizedOutputMode is true,
      // chunk 2 completes the echo and exits sync mode -> gating on synchronizedOutputMode preserves prediction.
      await writeXterm(terminal, '\x1b[?2026h\x1b[?25l')
      expect(terminal.modes.synchronizedOutputMode).toBe(true)
      expect(engine.hasPendingPredictions()).toBe(true)
      await writeXterm(terminal, 'i\x1b[7m \x1b[0m\x1b[D\x1b[?2026l')
      expect(terminal.modes.synchronizedOutputMode).toBe(false)
      expect(engine.reconcile(snapshot, 340).visible).toBe(false)
      expect(engine.onUserInput({ data: '!', now: 350 }, snapshot).visible).toBe(true)
    } finally {
      terminal.dispose()
    }
  })
})
