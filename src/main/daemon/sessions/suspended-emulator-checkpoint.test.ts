import '../emulation/xterm-env-polyfill'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { HeadlessEmulator } from '../emulation/headless-emulator'
import { Session } from './session'
import { SessionEmulatorSlot } from './session-emulator-slot'
import { hydrateOutputPlaneHandoverState } from './session-handover-state'
import { SessionOutputPlane } from './session-output-plane'
import { lz4CompressBlock, lz4DecompressBlock } from './checkpoint-lz4-block'
import { enqueuePacedSuspend } from './idle-emulator-suspend-pacer'
import {
  captureSuspendedCheckpointSteps,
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
  it('discards the in-flight checkpoint on new output or a replacement PTY generation', async () => {
    vi.useFakeTimers()
    const options = { cols: 80, rows: 10, scrollback: 1500 }
    const emulator = new HeadlessEmulator(options)
    let generation = 0
    const slot = new SessionEmulatorSlot({
      emulator,
      recreateOptions: options,
      idleSuspendMs: 1000,
      canSuspend: () => true,
      incrementalSuspend: { getGeneration: () => generation }
    })
    try {
      await slot.write('history\r\n'.repeat(1200))
      vi.advanceTimersByTime(1000)
      expect(slot.peekResident()).toBe(emulator)
      await slot.write('fresh output')
      await vi.runOnlyPendingTimersAsync()
      generation += 1
      await vi.advanceTimersByTimeAsync(999)
      expect(slot.peekResident()).toBe(emulator)

      await vi.runAllTimersAsync()
      expect(slot.peekSuspendedCheckpoint()).not.toBeNull()
      expect(slot.getSnapshot()?.snapshotAnsi).toContain('fresh output')
      expect(slot.getSnapshot({ scrollbackRows: 1000 })?.snapshotAnsi).toContain('fresh output')
      expect(slot.peekResident()).toBeNull()
    } finally {
      slot.dispose()
      vi.useRealTimers()
    }
  })

  it('keeps an interrupted wake private and replays normal history before ordered alternate-screen writes', async () => {
    const options = { cols: 80, rows: 60, scrollback: 1000 }
    const source = new HeadlessEmulator(options)
    let generation = 1
    const row = `${'ab界🌙'.repeat(10)}\r\n`
    source.writeSync(
      `first row\r\n${row.repeat(800)}prompt\x1b[?1049h\x1b[Halt\x1b[60;1Hbottom\x1b[1;4H`
    )
    const capture = captureSuspendedCheckpointSteps(source)
    let step = capture.next()
    while (!step.done) {
      step = capture.next()
    }
    source.dispose()
    const slot = new SessionEmulatorSlot({
      initialCheckpoint: step.value,
      recreateOptions: options,
      idleSuspendMs: null,
      canSuspend: () => true,
      incrementalSuspend: { getGeneration: () => generation }
    })
    try {
      const interrupted = slot.write('stale')
      generation += 1
      await interrupted
      expect(slot.peekResident()).toBeNull()
      expect((await slot.getSnapshotOnChain(100))?.scrollbackAnsi).not.toContain('first row')
      const first = slot.write(' one')
      const second = slot.write(' two')
      expect(slot.peekResident()).toBeNull()
      await Promise.all([first, second])
      expect(slot.peekResident()?.getVisibleLines()[0]).toBe('alt one two')
      expect(slot.peekResident()?.getVisibleLines().at(-1)).toBe('bottom')
      await slot.write('\x1b[?1049l!')
      const lines = slot.peekResident()?.getBufferTailLines(1000)
      expect(lines?.[0]).toBe('first row')
      expect(lines?.[400]).toBe('ab界🌙'.repeat(10))
      expect(lines?.at(-1)).toBe('prompt!')
    } finally {
      slot.dispose()
    }
  })

  it.each([
    ['\x1b[3', 'prompt\x1b[31mRED'],
    ['\x1b[3\n', 'prompt\r\n\x1b[6C\x1b[31mRED'],
    ['\x1b[字幕', 'prompt幕1mRED']
  ])('replays only the pending parser state after resident handover (%j)', (tail, expected) => {
    const options = { cols: 40, rows: 4, idleSuspendMs: null }
    const source = new SessionOutputPlane(options)
    const seq = { n: 0 }
    let restored: SessionOutputPlane | undefined
    try {
      emitChunk(source, `prompt${tail}`, seq)
      restored = new SessionOutputPlane({
        ...options,
        handoverState: hydrateOutputPlaneHandoverState(source.exportHandoverState()!)
      })
      emitChunk(restored, '1mRED', seq)
      expect(restored.getSnapshot()?.snapshotAnsi).toContain(expected)
    } finally {
      source.disposeEmulator()
      restored?.disposeEmulator()
    }
  })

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
      preamble += 'before-suspend'

      emitChunk(live, preamble, liveSeq)
      emitChunk(suspending, preamble, suspSeq)

      expect(suspending.suspendEmulatorIfIdle()).toBe(true)
      const diag = suspending.getEmulatorDiagnostics()
      expect(diag.emulatorState).toBe('suspended')
      expect(diag.suspendedBytes).toBeGreaterThan(0)

      // Zero-wake reads: cwd, size, partial tail, full/bounded snapshot, visible projection, same-size resize.
      expect(suspending.getCwd()).toBe('/workspace/repo')
      expect(suspending.getAppliedSize()).toEqual({ cols: 80, rows: 24 })
      expect(suspending.getPartialEscapeTailAnsi()).toBe('')
      expect(suspending.getSnapshot()).toEqual(live.getSnapshot())
      expect(suspending.getSnapshot({ scrollbackRows: 500 })).toEqual(
        live.getSnapshot({ scrollbackRows: 500 })
      )
      expect(suspending.getVisibleProjection()).toEqual(live.getVisibleProjection())
      suspending.resize(80, 24)
      live.resize(80, 24)
      expect(suspending.getEmulatorDiagnostics().emulatorState).toBe('suspended')

      // Pop kitty stack after wake, then reflow via resize.
      const followUp = '\x1b[38;5;196mafter-wake\x1b[0m\x1b[<1u\r\nfinal-row'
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
      const approxMidpoint = Math.floor(transcript.length * 0.7)
      // Align split to a CSI introducer (ground state) so the fixture tests alt-screen suspension rather than mid-escape defer.
      const nextCsi = transcript.indexOf('\x1b[', approxMidpoint)
      const midpoint = nextCsi !== -1 ? nextCsi : approxMidpoint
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

  it('respects startup barrier, ?2026h guard, bounded retries, markDisposed, and Session exit', async () => {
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

      await vi.runAllTimersAsync()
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
      await vi.advanceTimersByTimeAsync(EXITED_SESSION_IDLE_SUSPEND_MS)
      await vi.runAllTimersAsync()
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

  it('preserves DECSC SGR/home, charsets, tab stops, LNM, REP/combining, and defers non-ground/clipped/DECSCA', () => {
    const checkPair = (setup: string, after: string, cols = 40, rows = 10) => {
      const live = new SessionOutputPlane({ cols, rows, idleSuspendMs: null })
      const susp = new SessionOutputPlane({ cols, rows, idleSuspendMs: null })
      const s1 = { n: 0 }
      const s2 = { n: 0 }
      try {
        emitChunk(live, setup, s1)
        emitChunk(susp, setup, s2)
        expect(susp.suspendEmulatorIfIdle()).toBe(true)
        emitChunk(live, after, s1)
        emitChunk(susp, after, s2)
        expect(susp.getSnapshot()).toEqual(live.getSnapshot())
        expect(susp.getVisibleProjection()).toEqual(live.getVisibleProjection())
      } finally {
        live.disposeEmulator()
        susp.disposeEmulator()
      }
    }

    // DECSC red pen -> green -> suspend -> DECRC -> Z must stay red.
    checkPair('\x1b[31mA\x1b7\x1b[32mB', '\x1b8Z')
    // ?47h with home (0,0) saved cursor must not be clobbered by ?1049h replay.
    checkPair('hello\x1b[?47hvim', '\x1b[?47l\x1b8X')
    // DEC Special Graphics charset ESC ( 0.
    checkPair('\x1b(0lq', 'qk')
    // Custom tab stops.
    checkPair('\x1b[3g\x1b[1;5H\x1bH\x1b[1;1H', '\tZ')
    // LNM newline mode CSI 20 h.
    checkPair('\x1b[20hABC', '\nZ')
    // CSI 5 b (REP) and combining acute across suspend.
    checkPair('ABC', '\x1b[5b')
    checkPair('cafe', '\u0301')
    // Full-width wrap-pending with precedingJoinState=0 must NOT leave REP armed after edge repaint.
    checkPair('abcdefg\x1b[0m', '\x1b[3b', 7, 3)
    // Origin-mode pending wrap repaint must NOT duplicate the edge char onto a lower row.
    checkPair('\x1b[2;3r\x1b[?6h\x1b[1;7Hx', '\x1b[0m', 7, 3)
    // Live cursor outside scroll margins under origin mode survives wake.
    checkPair('\x1b[2;3r\x1b[?47h\x1b[?6h\x1b[?47l', '!', 7, 3)
    // Latent SGR 58 underline color survives suspend; latent underline from DECRC/?1049l must NOT turn live; DECSC curly underline survives.
    checkPair('\x1b[58;5;196m', '\x1b[4mZ')
    checkPair('\x1b7\x1b[4mhdr\x1b8', 'text', 20, 4)
    checkPair('\x1b[?1049h\x1b[4mTUI\x1b[?1049l', 'text', 20, 4)
    checkPair('\x1b[4:3;58;5;196m\x1b7', '\x1b8Z', 20, 4)
    // Explicit ASCII ESC(B designation must persist so a later DECSC/DECRC does not leave DEC graphics stuck.
    checkPair('\x1b(B', '\x1b7\x1b(0lqk\x1b8abc', 20, 4)

    // Overwriting alternate cells turns 65 live links into 520 replay markers.
    const fragmented = `\x1b]8;;https://a.test\x07abcdefghijklmnop\x1b]8;;\x07\r${'x\x1b[C'.repeat(8)}\r\n`
    for (const deferredInput of [
      fragmented.repeat(65),
      '\x1b[38;5;',
      '\x9b3',
      `\x1b[?7l${'X'.repeat(14)}界B`,
      '\uD83D',
      '\x1b[1"qABC',
      '\x1b[1"q\x1b7\x1b[0"q',
      'Link: \x1b]8;;https://example.com\x1b\\part1'
    ]) {
      const plane = new SessionOutputPlane({ cols: 16, rows: 4, idleSuspendMs: null })
      try {
        emitChunk(plane, deferredInput, { n: 0 })
        expect(plane.suspendEmulatorIfIdle()).toBe(false)
      } finally {
        plane.disposeEmulator()
      }
    }

    // DECSCA cleared on leaving alt screen must not permanently block suspension.
    const decscaCleared = new SessionOutputPlane({ cols: 16, rows: 4, idleSuspendMs: null })
    try {
      emitChunk(decscaCleared, '\x1b[?1049h\x1b[1"qX\x1b[0"q\x1b[?1049l', { n: 0 })
      expect(decscaCleared.suspendEmulatorIfIdle()).toBe(true)
    } finally {
      decscaCleared.disposeEmulator()
    }

    // Clipped shrunk alt-screen defers AND must never corrupt xterm's shared _nullCell template on later ED 2.
    const clipped = new SessionOutputPlane({ cols: 16, rows: 4, idleSuspendMs: null })
    try {
      emitChunk(clipped, '\x1b[?1049h0123456789abcdef', { n: 0 })
      clipped.resize(8, 4)
      expect(clipped.suspendEmulatorIfIdle()).toBe(false)
      emitChunk(clipped, '\x1b[2J\x1b[H', { n: 100 })
      expect(clipped.getVisibleProjection()?.visibleProjection.lines).toEqual([])
      // Wide glyph straddling the right clip boundary must also defer suspension.
      emitChunk(clipped, '1234567界\x1b[H', { n: 200 })
      clipped.resize(16, 4)
      emitChunk(clipped, '\x1b[2J\x1b[H1234567界\x1b[H', { n: 300 })
      clipped.resize(8, 4)
      expect(clipped.suspendEmulatorIfIdle()).toBe(false)
      clipped.resize(16, 4)
      expect(clipped.getVisibleProjection()?.visibleProjection.lines[0]).toBe('1234567界')
    } finally {
      clipped.disposeEmulator()
    }

    // Non-reflowing Windows ConPTY scrollback with clipped columns defers suspension and preserves text on widen.
    const conptyClipped = new SessionOutputPlane({
      cols: 16,
      rows: 4,
      scrollback: 20,
      idleSuspendMs: null,
      windowsPty: { backend: 'conpty', buildNumber: 19041 }
    })
    try {
      emitChunk(conptyClipped, '0123456789abcdef\r\n1\r\n2\r\n3\r\n4\r\n5\r\n', { n: 0 })
      conptyClipped.resize(8, 4)
      expect(conptyClipped.suspendEmulatorIfIdle()).toBe(false)
      conptyClipped.resize(16, 4)
      expect(conptyClipped.getSnapshot()?.snapshotAnsi).toContain('0123456789abcdef')
    } finally {
      conptyClipped.disposeEmulator()
    }
  })

  it('cancels queued pacer suspension when new activity arrives during the yield window', async () => {
    vi.useFakeTimers()
    const p1 = new SessionOutputPlane({ cols: 40, rows: 10, idleSuspendMs: 1_000 })
    const p2 = new SessionOutputPlane({ cols: 40, rows: 10, idleSuspendMs: 1_000 })
    try {
      // Interrupt p2 while p1 is yielding between capture steps.
      vi.advanceTimersByTime(1_000)
      expect(p1.getEmulatorDiagnostics().emulatorState).toBe('resident')
      expect(p2.getEmulatorDiagnostics().emulatorState).toBe('resident')

      emitChunk(p2, 'active-output\r\n', { n: 0 })
      await vi.advanceTimersByTimeAsync(50)
      expect(p1.getEmulatorDiagnostics().emulatorState).toBe('suspended')
      expect(p2.getEmulatorDiagnostics().emulatorState).toBe('resident')

      // Slow capture (>25ms) must still force a yield before the next overdue target runs.
      const ran: string[] = []
      vi.setSystemTime(Date.now() + 1_000)
      enqueuePacedSuspend({
        runPacedSuspend: () => {
          ran.push('first')
          vi.setSystemTime(Date.now() + 60)
        }
      })
      enqueuePacedSuspend({
        runPacedSuspend: () => {
          ran.push('second')
        }
      })
      expect(ran).toEqual(['first'])
      vi.advanceTimersByTime(24)
      expect(ran).toEqual(['first'])
      vi.advanceTimersByTime(1)
      expect(ran).toEqual(['first', 'second'])
    } finally {
      p1.disposeEmulator()
      p2.disposeEmulator()
      vi.useRealTimers()
    }
  })
})
