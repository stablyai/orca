import '../emulation/xterm-env-polyfill'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Session } from './session'
import { SessionOutputPlane } from './session-output-plane'
import { lz4CompressBlock, lz4DecompressBlock } from './checkpoint-lz4-block'
import {
  DEFAULT_DAEMON_IDLE_SUSPEND_MS,
  EXITED_SESSION_IDLE_SUSPEND_MS,
  MAX_IDLE_SUSPEND_MS,
  resolveDaemonIdleSuspendMs
} from './suspended-emulator-checkpoint'

function emitChunk(plane: SessionOutputPlane, data: string, seq: { n: number }): void {
  const start = seq.n
  seq.n += data.length
  plane.emit({ data, rawStartSeq: start, rawEndSeq: seq.n, transformed: false })
}

describe('idle emulator checkpoint suspension', () => {
  it('preserves VT, modes, kitty stacks, modifyOtherKeys disarm, CWD, empty title, partial escape, and zero-wake reads', () => {
    const live = new SessionOutputPlane({
      cols: 80,
      rows: 24,
      scrollback: 500,
      idleSuspendMs: null
    })
    const suspending = new SessionOutputPlane({
      cols: 80,
      rows: 24,
      scrollback: 500,
      idleSuspendMs: null
    })
    const liveSeq = { n: 0 }
    const suspSeq = { n: 0 }
    live.attachClient({ onData: () => {}, onExit: () => {} })
    suspending.attachClient({ onData: () => {}, onExit: () => {} })

    try {
      let preamble = ''
      for (let i = 0; i < 60; i += 1) {
        preamble += `\x1b[38;5;${(i % 200) + 16}mline-${String(i).padStart(3, '0')}\x1b[0m\r\n`
      }
      preamble += '\x1b]7;file://host/workspace/repo\x07'
      preamble += '\x1b]0;build-pane\x07\x1b]0;\x07'
      preamble += '\x1b]8;;https://example.com/docs\x1b\\docs\x1b]8;;\x1b\\\r\n'
      // Exercise kitty keyboard stack + explicit modifyOtherKeys disarm (armed=true, level=0).
      preamble += '\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[>4;2m\x1b[>4;0m\x1b[>1u\x1b[>5u'
      preamble += 'before-\x1b[38;5;'

      emitChunk(live, preamble, liveSeq)
      emitChunk(suspending, preamble, suspSeq)

      expect(suspending.suspendEmulatorIfIdle()).toBe(true)
      const diag = suspending.getEmulatorDiagnostics()
      expect(diag.emulatorState).toBe('suspended')
      expect(diag.suspendedBytes).toBeGreaterThan(0)

      // Zero-wake reads: cwd, size, partial tail, full/bounded snapshot, visible projection, same-size resize.
      expect(suspending.getCwd()).toBe('/workspace/repo')
      expect(suspending.getAppliedSize()).toEqual({ cols: 80, rows: 24 })
      expect(suspending.getPartialEscapeTailAnsi()).toBe('\x1b[38;5;')
      expect(suspending.getSnapshot()).toEqual(live.getSnapshot())
      expect(suspending.getSnapshot({ scrollbackRows: 500 })).toEqual(
        live.getSnapshot({ scrollbackRows: 500 })
      )
      expect(suspending.getVisibleProjection()).toEqual(live.getVisibleProjection())
      suspending.resize(80, 24)
      live.resize(80, 24)
      expect(suspending.getEmulatorDiagnostics().emulatorState).toBe('suspended')

      // Complete split escape + pop kitty stack after wake, then reflow via resize.
      const followUp = '196mafter-wake\x1b[0m\x1b[<1u\r\nfinal-row'
      emitChunk(live, followUp, liveSeq)
      emitChunk(suspending, followUp, suspSeq)
      expect(suspending.getEmulatorDiagnostics().emulatorState).toBe('resident')
      expect(suspending.getSnapshot()?.modes.kittyKeyboardFlags).toBe(1)
      expect(suspending.getSnapshot()?.modes.modifyOtherKeys).toBe(0)
      expect(suspending.getSnapshot()?.lastTitle).toBe('')

      live.resize(100, 30)
      suspending.resize(100, 30)
      expect(suspending.getSnapshot()).toEqual(live.getSnapshot())
      expect(suspending.getVisibleProjection()).toEqual(live.getVisibleProjection())
    } finally {
      live.disposeEmulator()
      suspending.disposeEmulator()
    }
  })

  it('does not inject scrollback row 0 on full-scrollback wrap-pending wake or leave ghost OSC 8 links', () => {
    const live = new SessionOutputPlane({ cols: 80, rows: 6, scrollback: 10, idleSuspendMs: null })
    const susp = new SessionOutputPlane({ cols: 80, rows: 6, scrollback: 10, idleSuspendMs: null })
    const liveSeq = { n: 0 }
    const suspSeq = { n: 0 }

    try {
      let data = '\x1b]8;;https://example.com/old\x1b\\old-link\x1b]8;;\x1b\\\r\n'
      for (let i = 1; i < 20; i += 1) {
        data += `line-${i}\r\n`
      }
      data += `\x1b[1;31m${'Z'.repeat(80)}\x1b[0;32m`

      emitChunk(live, data, liveSeq)
      emitChunk(susp, data, suspSeq)

      expect(susp.suspendEmulatorIfIdle()).toBe(true)
      emitChunk(live, '!', liveSeq)
      emitChunk(susp, '!', suspSeq)
      expect(susp.getVisibleProjection()).toEqual(live.getVisibleProjection())

      // Clear screen + switch to alt screen: OSC 8 links must clear cleanly with zero ghost rows.
      const clearAndAlt = '\x1b[2J\x1b[Hplain\x1b[?1049hvim'
      emitChunk(live, clearAndAlt, liveSeq)
      emitChunk(susp, clearAndAlt, suspSeq)
      expect(susp.getSnapshot()?.oscLinks).toEqual([])
      expect(susp.getSnapshot()).toEqual(live.getSnapshot())
    } finally {
      live.disposeEmulator()
      susp.disposeEmulator()
    }
  })

  it('preserves normal-screen kitty flags and scroll region across alt-screen suspend/wake', () => {
    const live = new SessionOutputPlane({
      cols: 80,
      rows: 10,
      scrollback: 100,
      idleSuspendMs: null
    })
    const susp = new SessionOutputPlane({
      cols: 80,
      rows: 10,
      scrollback: 100,
      idleSuspendMs: null
    })
    const liveSeq = { n: 0 }
    const suspSeq = { n: 0 }

    try {
      const enterAlt = 'row1\r\nrow2\r\n\x1b[2;5r\x1b[5;1H\x1b[=1;1u\x1b[?1049h\x1b[=5;1uvim'
      emitChunk(live, enterAlt, liveSeq)
      emitChunk(susp, enterAlt, suspSeq)
      expect(susp.suspendEmulatorIfIdle()).toBe(true)

      const exitAlt = '\x1b[?1049l\n\n\nX'
      emitChunk(live, exitAlt, liveSeq)
      emitChunk(susp, exitAlt, suspSeq)
      expect(susp.getSnapshot()?.modes.kittyKeyboardFlags).toBe(1)
      expect(susp.getSnapshot()).toEqual(live.getSnapshot())
    } finally {
      live.disposeEmulator()
      susp.disposeEmulator()
    }
  })

  it.each(['vim.txt', 'less.txt', 'nano.txt'])(
    'preserves alternate-screen TUI snapshot parity across suspend/wake (%s)',
    (fixtureName) => {
      const transcript = readFileSync(
        resolve(__dirname, '../__fixtures__/pty-transcripts', fixtureName),
        'utf8'
      )
      const midpoint = Math.floor(transcript.length * 0.7)
      const partA = transcript.slice(0, midpoint)
      const partB = transcript.slice(midpoint)

      const live = new SessionOutputPlane({ cols: 80, rows: 24, idleSuspendMs: null })
      const suspending = new SessionOutputPlane({ cols: 80, rows: 24, idleSuspendMs: null })
      const liveSeq = { n: 0 }
      const suspSeq = { n: 0 }

      try {
        emitChunk(live, partA, liveSeq)
        emitChunk(suspending, partA, suspSeq)

        expect(suspending.suspendEmulatorIfIdle()).toBe(true)
        const suspendedSnapshot = suspending.getSnapshot()
        expect(suspendedSnapshot?.modes.alternateScreen).toBe(true)
        expect(suspendedSnapshot).toEqual(live.getSnapshot())

        emitChunk(live, partB, liveSeq)
        emitChunk(suspending, partB, suspSeq)
        expect(suspending.getSnapshot()).toEqual(live.getSnapshot())
      } finally {
        live.disposeEmulator()
        suspending.disposeEmulator()
      }
    }
  )

  it('respects startup barrier, ?2026h guard, bounded retries, markDisposed, and Session exit', () => {
    vi.useFakeTimers()
    let barrierReady = false
    const plane = new SessionOutputPlane({
      cols: 80,
      rows: 24,
      canSuspend: () => barrierReady,
      idleSuspendMs: 1_000
    })
    const seq = { n: 0 }

    try {
      plane.installDeviceAttributesFilter()
      // Bounded deferred retries ensure runAllTimers terminates cleanly instead of spinning forever.
      vi.runAllTimers()
      expect(plane.getEmulatorDiagnostics().emulatorState).toBe('resident')

      plane.releaseDeviceAttributesFilter()
      vi.advanceTimersByTime(1_000)
      expect(plane.getEmulatorDiagnostics().emulatorState).toBe('resident')

      barrierReady = true
      emitChunk(plane, '\x1b[?2026hpartial-frame', seq)
      vi.advanceTimersByTime(1_000)
      expect(plane.getEmulatorDiagnostics().emulatorState).toBe('resident')

      emitChunk(plane, '\x1b[?2026l', seq)
      vi.advanceTimersByTime(600)
      plane.noteActivity()
      vi.advanceTimersByTime(600)
      expect(plane.getEmulatorDiagnostics().emulatorState).toBe('resident')

      vi.advanceTimersByTime(400)
      expect(plane.getEmulatorDiagnostics().emulatorState).toBe('suspended')

      // Trimmed read strictly smaller than scrollbackLines wakes; markDisposed stops later wakes.
      emitChunk(plane, '0\r\n1\r\n2\r\n3\r\n4\r\n', seq)
      expect(plane.suspendEmulatorIfIdle()).toBe(true)
      plane.markDisposed()
      emitChunk(plane, 'late-after-dispose', seq)
      expect(plane.getEmulatorDiagnostics().emulatorState).toBe('suspended')
    } finally {
      plane.disposeEmulator()
      vi.useRealTimers()
    }

    vi.useFakeTimers()
    let fireExit: (code: number) => void = () => {}
    const session = new Session({
      sessionId: 'exit-suspend-test',
      subprocess: {
        pid: 4242,
        shellPath: '/bin/zsh',
        write: () => {},
        resize: () => {},
        kill: () => {},
        forceKill: () => {},
        terminateOwnedTree: () => 'unavailable',
        signal: () => {},
        getForegroundProcess: () => null,
        dispose: () => {},
        onData: () => ({ dispose: () => {} }),
        onExit: (cb) => {
          fireExit = cb
          return { dispose: () => {} }
        }
      },
      cols: 80,
      rows: 24,
      shellReadySupported: true
    })
    try {
      // Pre-ready process exit still allows suspension within EXITED_SESSION_IDLE_SUSPEND_MS.
      fireExit(0)
      vi.advanceTimersByTime(EXITED_SESSION_IDLE_SUSPEND_MS)
      expect(session.getEmulatorDiagnostics().emulatorState).toBe('suspended')
    } finally {
      session.dispose()
      vi.useRealTimers()
    }
  })

  it('parses ORCA_DAEMON_IDLE_SUSPEND_MS bounds and disable tokens', () => {
    expect(resolveDaemonIdleSuspendMs(undefined)).toBe(DEFAULT_DAEMON_IDLE_SUSPEND_MS)
    expect(resolveDaemonIdleSuspendMs('0')).toBeNull()
    expect(resolveDaemonIdleSuspendMs('00')).toBeNull()
    expect(resolveDaemonIdleSuspendMs('+0')).toBeNull()
    expect(resolveDaemonIdleSuspendMs('-0')).toBeNull()
    expect(resolveDaemonIdleSuspendMs('off')).toBeNull()
    expect(resolveDaemonIdleSuspendMs('FALSE')).toBeNull()
    expect(resolveDaemonIdleSuspendMs('250')).toBe(250)
    expect(resolveDaemonIdleSuspendMs(String(MAX_IDLE_SUSPEND_MS + 999))).toBe(MAX_IDLE_SUSPEND_MS)
    expect(resolveDaemonIdleSuspendMs('-5')).toBe(DEFAULT_DAEMON_IDLE_SUSPEND_MS)
    expect(resolveDaemonIdleSuspendMs('not-a-number')).toBe(DEFAULT_DAEMON_IDLE_SUSPEND_MS)
  })

  it('round-trips and bounds-checks LZ4 checkpoint blocks across empty, random, repetitive, and corrupt inputs', () => {
    const cases: Uint8Array[] = [
      new Uint8Array(0),
      new Uint8Array([42]),
      Uint8Array.from({ length: 1024 }, (_, i) => (i * 73 + 19) & 255),
      Buffer.from('A'.repeat(100_000), 'utf8'),
      Buffer.from('\x1b[38;5;196mbuild step ok\x1b[0m\r\n'.repeat(2_000), 'utf8')
    ]
    for (const input of cases) {
      const compressed = lz4CompressBlock(input)
      const decoded = lz4DecompressBlock(compressed, input.length)
      expect(Buffer.compare(Buffer.from(input), Buffer.from(decoded))).toBe(0)
    }
    expect(() => lz4DecompressBlock(new Uint8Array([0xf0]), 10)).toThrow()
    expect(() => lz4DecompressBlock(new Uint8Array([0x00, 0x00, 0x00]), 10)).toThrow()
    expect(() => lz4DecompressBlock(new Uint8Array([0x10, 65]), 2)).toThrow()
  })
})
