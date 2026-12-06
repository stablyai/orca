import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/xterm'
import {
  isTerminalCursorBlinkSuspended,
  resumeTerminalCursorBlink,
  setTerminalCursorBlinkOption,
  suspendTerminalCursorBlink
} from './pane-cursor-blink-suspension'

type DecPrivateModes = {
  cursorBlink?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isDecPrivateModes(value: unknown): value is DecPrivateModes {
  return (
    isRecord(value) && (value.cursorBlink === undefined || typeof value.cursorBlink === 'boolean')
  )
}

function writeToTerminal(terminal: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => terminal.write(data, resolve))
}

function getCoreRecord(terminal: Terminal): Record<string, unknown> {
  if (!isRecord(terminal) || !isRecord(terminal._core)) {
    throw new Error('Expected xterm _core to exist')
  }
  return terminal._core
}

function getDecPrivateModes(terminal: Terminal): DecPrivateModes {
  const core = getCoreRecord(terminal)
  if (!isRecord(core.coreService) || !isDecPrivateModes(core.coreService.decPrivateModes)) {
    throw new Error('Expected xterm coreService.decPrivateModes to exist')
  }
  return core.coreService.decPrivateModes
}

function attachBlinkSyncProbe(terminal: Terminal): boolean[] {
  const syncedEffectiveBlink: boolean[] = []
  const core = getCoreRecord(terminal)
  const modes = getDecPrivateModes(terminal)
  core._renderService = {
    refreshRows() {},
    _renderer: {
      value: {
        _updateCursorBlink() {
          syncedEffectiveBlink.push((modes.cursorBlink ?? terminal.options.cursorBlink) === true)
        }
      }
    }
  }
  return syncedEffectiveBlink
}

describe('pane-cursor-blink-suspension', () => {
  it('suspends and restores DECSCUSR blink when options.cursorBlink is false and syncs the renderer', async () => {
    const terminal = new Terminal({ cursorBlink: false })
    try {
      const synced = attachBlinkSyncProbe(terminal)
      const decModes = getDecPrivateModes(terminal)

      // CSI 1 SP q enables DECSCUSR blinking block cursor even when options.cursorBlink is false.
      await writeToTerminal(terminal, '\x1b[1 q')
      expect(decModes.cursorBlink).toBe(true)
      expect(terminal.options.cursorBlink).toBe(false)

      suspendTerminalCursorBlink(terminal, 'visibility')
      expect(isTerminalCursorBlinkSuspended(terminal)).toBe(true)
      expect(isTerminalCursorBlinkSuspended(terminal, 'visibility')).toBe(true)
      expect(isTerminalCursorBlinkSuspended(terminal, 'chat-cover')).toBe(false)
      expect(decModes.cursorBlink).toBe(false)
      expect(terminal.options.cursorBlink).toBe(false)
      expect(synced).toEqual([false])

      resumeTerminalCursorBlink(terminal, 'visibility')
      expect(isTerminalCursorBlinkSuspended(terminal)).toBe(false)
      expect(decModes.cursorBlink).toBe(true)
      expect(terminal.options.cursorBlink).toBe(false)
      expect(synced).toEqual([false, true])
    } finally {
      terminal.dispose()
    }
  })

  it('preserves CSI 0 SP q reset emitted while hidden without clobbering it on resume', async () => {
    const terminal = new Terminal({ cursorBlink: false })
    try {
      const synced = attachBlinkSyncProbe(terminal)
      const decModes = getDecPrivateModes(terminal)

      await writeToTerminal(terminal, '\x1b[1 q')
      expect(decModes.cursorBlink).toBe(true)

      suspendTerminalCursorBlink(terminal, 'visibility')
      expect(decModes.cursorBlink).toBe(false)
      expect(synced).toEqual([false])

      // CSI 0 SP q resets DECSCUSR cursor blink back to undefined while the terminal is hidden.
      await writeToTerminal(terminal, '\x1b[0 q')
      expect(decModes.cursorBlink).toBeUndefined()

      resumeTerminalCursorBlink(terminal, 'visibility')
      expect(isTerminalCursorBlinkSuspended(terminal)).toBe(false)
      expect(decModes.cursorBlink).toBeUndefined()
      expect(terminal.options.cursorBlink).toBe(false)
      expect(synced).toEqual([false])
    } finally {
      terminal.dispose()
    }
  })

  it('syncs renderer blink on resume if DECSCUSR blinking was enabled while hidden', async () => {
    const terminal = new Terminal({ cursorBlink: false })
    try {
      const synced = attachBlinkSyncProbe(terminal)
      const decModes = getDecPrivateModes(terminal)

      suspendTerminalCursorBlink(terminal, 'visibility')
      expect(synced).toEqual([])

      await writeToTerminal(terminal, '\x1b[1 q')
      expect(decModes.cursorBlink).toBe(true)

      resumeTerminalCursorBlink(terminal, 'visibility')
      expect(decModes.cursorBlink).toBe(true)
      expect(terminal.options.cursorBlink).toBe(false)
      expect(synced).toEqual([true])
    } finally {
      terminal.dispose()
    }
  })

  it('tracks overlapping visibility and chat-cover reasons independently', () => {
    const terminal = new Terminal({ cursorBlink: true })
    try {
      suspendTerminalCursorBlink(terminal, 'visibility')
      suspendTerminalCursorBlink(terminal, 'chat-cover')
      expect(terminal.options.cursorBlink).toBe(false)
      expect(isTerminalCursorBlinkSuspended(terminal, 'visibility')).toBe(true)
      expect(isTerminalCursorBlinkSuspended(terminal, 'chat-cover')).toBe(true)

      resumeTerminalCursorBlink(terminal, 'visibility')
      expect(isTerminalCursorBlinkSuspended(terminal)).toBe(true)
      expect(isTerminalCursorBlinkSuspended(terminal, 'visibility')).toBe(false)
      expect(isTerminalCursorBlinkSuspended(terminal, 'chat-cover')).toBe(true)
      expect(terminal.options.cursorBlink).toBe(false)

      resumeTerminalCursorBlink(terminal, 'chat-cover')
      expect(isTerminalCursorBlinkSuspended(terminal)).toBe(false)
      expect(terminal.options.cursorBlink).toBe(true)

      // Reverse order: chat-cover then visibility.
      suspendTerminalCursorBlink(terminal, 'chat-cover')
      suspendTerminalCursorBlink(terminal, 'visibility')
      resumeTerminalCursorBlink(terminal, 'chat-cover')
      expect(isTerminalCursorBlinkSuspended(terminal, 'visibility')).toBe(true)
      expect(terminal.options.cursorBlink).toBe(false)

      resumeTerminalCursorBlink(terminal, 'visibility')
      expect(isTerminalCursorBlinkSuspended(terminal)).toBe(false)
      expect(terminal.options.cursorBlink).toBe(true)
    } finally {
      terminal.dispose()
    }
  })

  it('updates parked cursorBlink option via setTerminalCursorBlinkOption without losing reasons or DEC mode', async () => {
    const terminal = new Terminal({ cursorBlink: false })
    try {
      const decModes = getDecPrivateModes(terminal)
      await writeToTerminal(terminal, '\x1b[1 q')

      suspendTerminalCursorBlink(terminal, 'visibility')
      suspendTerminalCursorBlink(terminal, 'chat-cover')
      setTerminalCursorBlinkOption(terminal, true)

      expect(terminal.options.cursorBlink).toBe(false)
      expect(isTerminalCursorBlinkSuspended(terminal, 'visibility')).toBe(true)
      expect(isTerminalCursorBlinkSuspended(terminal, 'chat-cover')).toBe(true)
      expect(decModes.cursorBlink).toBe(false)

      resumeTerminalCursorBlink(terminal, 'visibility')
      expect(terminal.options.cursorBlink).toBe(false)
      expect(decModes.cursorBlink).toBe(false)

      resumeTerminalCursorBlink(terminal, 'chat-cover')
      expect(isTerminalCursorBlinkSuspended(terminal)).toBe(false)
      expect(terminal.options.cursorBlink).toBe(true)
      expect(decModes.cursorBlink).toBe(true)

      setTerminalCursorBlinkOption(terminal, false)
      expect(terminal.options.cursorBlink).toBe(false)
    } finally {
      terminal.dispose()
    }
  })
})
