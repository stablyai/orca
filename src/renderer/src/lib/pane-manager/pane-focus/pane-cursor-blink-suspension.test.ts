import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/xterm'
import {
  isTerminalCursorBlinkSuspended,
  resumeTerminalCursorBlink,
  setTerminalCursorBlinkOption,
  suspendTerminalCursorBlink
} from './pane-cursor-blink-suspension'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readDecCursorModes(terminal: Terminal): { cursorBlink?: boolean; cursorStyle?: string } {
  if (
    !isRecord(terminal) ||
    !isRecord(terminal._core) ||
    !isRecord(terminal._core.coreService) ||
    !isRecord(terminal._core.coreService.decPrivateModes)
  ) {
    throw new Error('Expected xterm coreService.decPrivateModes')
  }
  const { cursorBlink, cursorStyle } = terminal._core.coreService.decPrivateModes
  return {
    cursorBlink: typeof cursorBlink === 'boolean' ? cursorBlink : undefined,
    cursorStyle: typeof cursorStyle === 'string' ? cursorStyle : undefined
  }
}

function write(terminal: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => terminal.write(data, resolve))
}

describe('pane-cursor-blink-suspension', () => {
  it('suspends on 0->1 holds, only resumes on 1->0, and isolates parked option writes', () => {
    const terminal = new Terminal({ cursorBlink: true })
    try {
      suspendTerminalCursorBlink(terminal, 'visibility')
      suspendTerminalCursorBlink(terminal, 'chat-cover')
      setTerminalCursorBlinkOption(terminal, false)
      expect(terminal.options.cursorBlink).toBe(false)
      expect(isTerminalCursorBlinkSuspended(terminal)).toBe(true)

      resumeTerminalCursorBlink(terminal, 'visibility')
      expect(isTerminalCursorBlinkSuspended(terminal)).toBe(true)

      setTerminalCursorBlinkOption(terminal, true)
      expect(terminal.options.cursorBlink).toBe(false)

      resumeTerminalCursorBlink(terminal, 'chat-cover')
      expect(isTerminalCursorBlinkSuspended(terminal)).toBe(false)
      expect(terminal.options.cursorBlink).toBe(true)
    } finally {
      terminal.dispose()
    }
  })

  it('restores DECSCUSR blink on resume, but preserves CSI 0 SP q resets and terminal.reset() emitted while suspended', async () => {
    const terminal = new Terminal({ cursorBlink: false })
    try {
      await write(terminal, '\x1b[1 q')
      suspendTerminalCursorBlink(terminal, 'chat-cover')
      expect(readDecCursorModes(terminal).cursorBlink).toBe(false)
      resumeTerminalCursorBlink(terminal, 'chat-cover')
      expect(readDecCursorModes(terminal).cursorBlink).toBe(true)

      suspendTerminalCursorBlink(terminal, 'chat-cover')
      await write(terminal, '\x1b[0 q')
      resumeTerminalCursorBlink(terminal, 'chat-cover')
      expect(readDecCursorModes(terminal).cursorBlink).toBeUndefined()

      await write(terminal, '\x1b[1 q')
      suspendTerminalCursorBlink(terminal, 'chat-cover')
      terminal.reset()
      resumeTerminalCursorBlink(terminal, 'chat-cover')
      expect(readDecCursorModes(terminal).cursorBlink).toBeUndefined()
    } finally {
      terminal.dispose()
    }
  })

  it('preserves steady DECSCUSR (CSI 4 SP q) received while suspended instead of re-enabling blink on resume', async () => {
    const terminal = new Terminal({ cursorBlink: true })
    try {
      await write(terminal, '\x1b[1 q')
      suspendTerminalCursorBlink(terminal, 'chat-cover')
      expect(readDecCursorModes(terminal).cursorBlink).toBe(false)
      await write(terminal, '\x1b[4 q')
      resumeTerminalCursorBlink(terminal, 'chat-cover')
      expect(readDecCursorModes(terminal)).toEqual({ cursorBlink: false, cursorStyle: 'underline' })
      expect(terminal.options.cursorBlink).toBe(true)
    } finally {
      terminal.dispose()
    }
  })

  it('keeps blinking DECSCUSR (CSI 5 SP q) paused while suspended and restores blinking bar on resume', async () => {
    const terminal = new Terminal({ cursorBlink: false })
    try {
      suspendTerminalCursorBlink(terminal, 'chat-cover')
      await write(terminal, '\x1b[5 q')
      expect(readDecCursorModes(terminal)).toEqual({ cursorBlink: false, cursorStyle: 'bar' })
      resumeTerminalCursorBlink(terminal, 'chat-cover')
      expect(readDecCursorModes(terminal)).toEqual({ cursorBlink: true, cursorStyle: 'bar' })
    } finally {
      terminal.dispose()
    }
  })
})
