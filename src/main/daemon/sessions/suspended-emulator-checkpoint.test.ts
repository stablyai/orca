import '../emulation/xterm-env-polyfill'
import { describe, expect, it } from 'vitest'
import { TerminalShellRecoveryBarrier } from '../shell-readiness/terminal-shell-recovery-barrier'
import { SessionOutputPlane } from './session-output-plane'
import { hydrateOutputPlaneHandoverState } from './session-handover-state'
import { lz4CompressBlock, lz4DecompressBlock } from './checkpoint-lz4-block'

function emitChunk(plane: SessionOutputPlane, data: string, seq: { n: number }): void {
  const start = seq.n
  seq.n += data.length
  plane.emit({ data, rawStartSeq: start, rawEndSeq: seq.n, transformed: false })
}

describe('idle emulator checkpoint suspension', () => {
  it.each([
    { foreground: 'shell', visible: 'history', alternate: false },
    { foreground: 'new job', visible: 'fullscreen', alternate: true }
  ])(
    'preserves the $foreground screen if it owns the PTY when exit proof returns',
    async ({ foreground, visible, alternate }) => {
      const options = { cols: 32, rows: 4, idleSuspendMs: null }
      const live = new SessionOutputPlane(options)
      let adopted: SessionOutputPlane | undefined
      try {
        emitChunk(live, 'history\r\n\x1b]133;C\x07\x1b[?1049h\x1b[Hfullscreen', { n: 0 })
        const record = live.exportHandoverState()
        if (!record) {
          throw new Error('Missing handover checkpoint')
        }
        const output = new SessionOutputPlane({
          ...options,
          handoverState: hydrateOutputPlaneHandoverState(record)
        })
        adopted = output
        let atShell = true
        const barrier = new TerminalShellRecoveryBarrier({
          inheritedScreenAtShell: () => atShell,
          confirmShellForeground: async () => true,
          isAlive: () => true,
          release: (emission) => output.emit(emission)
        })
        const data = '\x1b]133;D;137\x07\x1b]133;A\x07prompt$ '
        barrier.accept({ data, rawStartSeq: 0, rawEndSeq: data.length, transformed: false })
        atShell = foreground === 'shell'
        await barrier.idle()
        barrier.dispose()
        const snapshot = output.getSnapshot()
        expect(snapshot?.snapshotAnsi).toContain(visible)
        expect(snapshot?.snapshotAnsi).toContain('prompt$')
        expect(snapshot?.modes.alternateScreen).toBe(alternate)
      } finally {
        adopted?.disposeEmulator()
        live.disposeEmulator()
      }
    }
  )

  it('keeps the PTY bytes but withholds an incomplete screen from handover', () => {
    const live = new SessionOutputPlane({ cols: 32, rows: 4, idleSuspendMs: null })
    const seq = { n: 0 }
    let output = ''
    try {
      live.attachClient({
        onData: (data) => {
          output += data
        },
        onExit: () => {}
      })
      live.responderParser.registerCsiHandler({ final: 'm' }, () => {
        throw new Error('failed SGR')
      })
      emitChunk(live, 'one\x1b[mTWO', seq)
      emitChunk(live, 'three', seq)
      expect(output).toBe('one\x1b[mTWOthree')
      expect(live.getSnapshot()).toBeNull()
      expect(live.getVisibleProjection()).toBeNull()
      expect(live.exportHandoverState()).toBeNull()
    } finally {
      live.disposeEmulator()
    }
  })

  it.each([
    { name: 'C1', chunks: ['abc\x9b3'] },
    { name: 'capped CSI', chunks: [`abc\x1b[${'0'.repeat(4096)}`, '3'] }
  ])('keeps a split $name on the live owner until it can be transferred intact', ({ chunks }) => {
    const options = { cols: 16, rows: 4, idleSuspendMs: null }
    const live = new SessionOutputPlane(options)
    const seq = { n: 0 }
    let adopted: SessionOutputPlane | undefined
    try {
      for (const chunk of chunks) {
        emitChunk(live, chunk, seq)
      }
      expect(live.exportHandoverState()).toBeNull()
      emitChunk(live, '1mX', seq)
      const record = live.exportHandoverState()
      if (!record) {
        throw new Error('Missing handover checkpoint after SGR completion')
      }
      adopted = new SessionOutputPlane({
        ...options,
        handoverState: hydrateOutputPlaneHandoverState(record)
      })
      emitChunk(adopted, 'Y', seq)
      expect(adopted.getSnapshot()?.snapshotAnsi).toContain('abc\x1b[31mXY')
    } finally {
      live.disposeEmulator()
      adopted?.disposeEmulator()
    }
  })

  it('keeps a private CSI in entry state across a separately written line feed', () => {
    const live = new SessionOutputPlane({ cols: 16, rows: 4, idleSuspendMs: null })
    const seq = { n: 0 }
    try {
      emitChunk(live, '\x1b[', seq)
      emitChunk(live, '\n', seq)
      expect(live.exportHandoverState()).toBeNull()
      emitChunk(live, '?1049hX', seq)
      expect(live.getSnapshot()?.modes.alternateScreen).toBe(true)
      expect(live.exportHandoverState()).not.toBeNull()
    } finally {
      live.disposeEmulator()
    }
  })

  it('completes a split SGR on handover without repeating its embedded line feed', () => {
    const options = { cols: 80, rows: 4, scrollback: 50, idleSuspendMs: null }
    const live = new SessionOutputPlane(options)
    let adopted: SessionOutputPlane | undefined
    try {
      emitChunk(live, '\x1b[4;1Habc\x1b[3\n1', { n: 0 })
      const record = live.exportHandoverState()
      if (!record) {
        throw new Error('Missing handover checkpoint')
      }
      adopted = new SessionOutputPlane({
        ...options,
        handoverState: hydrateOutputPlaneHandoverState(record)
      })
      emitChunk(adopted, 'mX', { n: 0 })
      const snapshot = adopted.getSnapshot()
      expect(snapshot?.scrollbackLines).toBe(1)
      expect(snapshot?.snapshotAnsi).toContain('abc\r\n\x1b[3C\x1b[31mX')
    } finally {
      live.disposeEmulator()
      adopted?.disposeEmulator()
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

    // Non-ground parser state (CSI / C1), malformed partial escape tail, pending high surrogate, active/saved DECSCA, and open OSC 8 link defer cleanly.
    for (const deferredInput of [
      '\x1b[38;5;',
      '\x9b3',
      '\x1b[字幕',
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
})
