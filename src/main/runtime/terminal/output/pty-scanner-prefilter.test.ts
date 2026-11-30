import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { TerminalCommandPaint } from '../input/terminal-command-paint'
import {
  _resetPtyEscapeBoundaryForTest,
  advancePtyEscapeBoundary,
  escapeBoundaryFields
} from '../../../ipc/pty/delivery/pty-escape-boundary'

const grid = { cols: 80, rows: 24 }

function createRuntime(deps?: ConstructorParameters<typeof OrcaRuntimeService>[2]) {
  const runtime = new OrcaRuntimeService(null, undefined, deps)
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => grid
  })
  return runtime
}

describe('PTY scanner sharing and wait-blocked prefilter', () => {
  afterEach(() => {
    vi.useRealTimers()
    _resetPtyEscapeBoundaryForTest()
  })

  it('shares pre-scanned escape boundary and OSC title across runtime, headless emulator, and delivery', async () => {
    const runtime = createRuntime()
    const ptyId = 'pty-shared-scan'
    try {
      const chunks = [
        '\x1b]0;agent ⠋ step 1\x07\x1b[32mhello\x1b[0m\r\n',
        'split \x1b[38;2;',
        '10;20;30mcolor\x1b[0m\x1b]0;split ',
        'title\x07\x1b]7;file:///tmp/demo\x07'
      ]
      const boundaries: { midEscape?: true | 'unknown' }[] = []
      for (let i = 0; i < chunks.length; i += 1) {
        runtime.onPtyData(ptyId, chunks[i], i + 1)
        const preScanned = runtime.consumeLastPtyEscapeBoundary(ptyId, chunks[i])
        expect(preScanned).toBeDefined()
        // Consumed once so a stale caller cannot reuse an earlier chunk's boundary.
        expect(runtime.consumeLastPtyEscapeBoundary(ptyId, chunks[i])).toBeUndefined()
        boundaries.push(
          escapeBoundaryFields(advancePtyEscapeBoundary(ptyId, chunks[i], preScanned))
        )
      }
      expect(boundaries).toEqual([{}, {}, { midEscape: true }, { midEscape: true }])

      const snapshot = await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)
      expect(snapshot?.lastTitle).toBe('split title')
      expect(snapshot?.cwd).toBe('/tmp/demo')
      expect(snapshot?.pendingEscapeTailAnsi).toBeUndefined()
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  })

  it('bypasses the 50ms wait-blocked throttle for mixed-case keywords split across the 31-char seam', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const runtime = createRuntime()
    const ptyId = 'pty-wait-seam'
    const handle = 'term_wait_seam'
    try {
      runtime.registerPty(ptyId, 'repo::/wt', null, {
        tabId: 'tab_wait_seam',
        leafId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        terminalHandle: handle
      })
      // First chunk runs immediately (elapsed >= 50ms from 0) and arms the 50ms throttle window.
      runtime.onPtyData(ptyId, 'initializing output\r\n', 1_000)
      // Second chunk within 50ms ends with the first half of a mixed-case blocked prompt keyword.
      vi.setSystemTime(1_010)
      runtime.onPtyData(ptyId, `${'x'.repeat(40)}Do Yo`, 1_010)
      // Third chunk within 50ms completes "Do You Trust" across the 31-char carry seam.
      vi.setSystemTime(1_020)
      runtime.onPtyData(ptyId, 'u TrUsT the files in this folder?\r\n', 1_020)

      // Advance wall clock without firing the 50ms timer: a flushed trailing scan would stamp 1_045,
      // whereas an immediate keyword bypass already stamped 1_020.
      vi.setSystemTime(1_045)
      const wait = await runtime.getTerminalInteractiveWait(handle)
      expect(wait).toMatchObject({ source: 'prompt-text', since: 1_020 })
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  })

  it('activates Freebuff multi-frame splitting mid-session across split OSC titles', async () => {
    const ptyId = 'pty-freebuff-mid'
    const events: { agentType?: string; state: string; prompt?: string }[] = []
    const runtime = createRuntime({
      onTerminalAgentStatus: (event) => {
        events.push({
          agentType: event.payload.agentType,
          state: event.payload.state,
          prompt: event.payload.prompt
        })
      }
    })
    try {
      runtime.registerPty(ptyId, 'repo::/wt', null, {
        tabId: 'tab_fb',
        leafId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        terminalHandle: 'term_fb'
      })
      const workingFrame =
        '\x1b[?1049h\x1b[?2026h\x1b[2J\x1b[H' +
        'thinking...\r\n' +
        '╭──────────╮\r\n' +
        '│          │\r\n' +
        '╰──────────╯\r\n' +
        '/model to change   Chat: 1\x1b[?2026l'
      const doneFrame =
        '\x1b[?2026h\x1b[2J\x1b[H' +
        '5m left  End session\r\n' +
        '╭──────────╮\r\n' +
        '│          │\r\n' +
        '╰──────────╯\r\n' +
        '/model to change   Chat: 1\x1b[?2026l'

      // Non-Freebuff shell traffic before Freebuff starts, then split Freebuff OSC title + two frames in one chunk.
      runtime.onPtyData(ptyId, 'zsh prompt\r\n\x1b]0;Freeb', 1)
      runtime.onPtyData(ptyId, `uff: ship fix\x07${workingFrame}${doneFrame}`, 2)
      await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)

      expect(events).toEqual([
        { agentType: 'freebuff', state: 'working', prompt: 'ship fix' },
        { agentType: 'freebuff', state: 'done', prompt: 'ship fix' }
      ])
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  })

  it('tracks TerminalCommandPaint composer readiness identically across 1-byte splits', () => {
    const paint = new TerminalCommandPaint()
    const reports = { lastOscTitleAt: null, lastExplicitAgentStatus: null }
    paint.observe('\x1b]133;C\x07', '', 1, reports)
    expect(paint.hasAgentComposer('claude-composer-prompt')).toBe(false)

    // Plain log lines without ESC[? never arm the composer marker.
    paint.observe(
      '\x1b[32mINFO\x1b[0m plain log ❯\u00a0\r\n',
      'INFO plain log ❯\u00a0\r\n',
      2,
      reports
    )
    expect(paint.hasAgentComposer('claude-composer-prompt')).toBe(false)

    // 1-byte split of ESC[?2031h + Claude composer pointer.
    for (const ch of '\x1b[?2031h❯\u00a0') {
      paint.observe(ch, ch, 3, reports)
    }
    expect(paint.hasAgentComposer('claude-composer-prompt')).toBe(true)
  })
})
