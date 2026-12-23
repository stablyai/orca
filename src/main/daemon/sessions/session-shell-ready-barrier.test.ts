import { describe, expect, it, vi } from 'vitest'
import { Session } from './session'
import { SessionShellReadyBarrier } from './session-shell-ready-barrier'
import type { SubprocessHandle } from './session-subprocess-handle'
import { HeadlessEmulator } from '../emulation/headless-emulator'

function recordingShell(shellPath: string) {
  const writes: string[] = []
  let emit: (data: string) => void = () => {}
  const subprocess: SubprocessHandle = {
    pid: 1234,
    shellPath,
    getForegroundProcess: () => null,
    write: (data: string) => {
      writes.push(data)
    },
    resize: () => {},
    kill: () => {},
    forceKill: () => {},
    terminateOwnedTree: () => 'unavailable',
    signal: () => {},
    onData: (cb) => {
      emit = cb
    },
    onExit: () => {},
    dispose: () => {}
  }

  return { subprocess, writes, output: (data: string) => emit(data) }
}

function createBarrier(shellReadyTimeoutMs = 50) {
  const { subprocess, writes } = recordingShell('/bin/zsh')
  const emulator = new HeadlessEmulator({ cols: 80, rows: 24 })
  const barrier = new SessionShellReadyBarrier({
    sessionId: 'sess-1',
    subprocess,
    responderTerminal: emulator.responderTerminal,
    shellReadySupported: true,
    shellReadyTimeoutMs,
    installDeviceAttributesFilter: () => {},
    releaseDeviceAttributesFilter: () => {},
    acceptStartupIngress: () => {}
  })

  return {
    barrier,
    writes,
    dispose: () => {
      barrier.dispose()
      emulator.dispose()
    }
  }
}

describe('SessionShellReadyBarrier typeahead clear invariants', () => {
  it('never sends Ctrl-U on shell-ready timeout when an rc-file reader may own stdin', () => {
    vi.useFakeTimers()
    const { barrier, writes, dispose } = createBarrier(50)
    try {
      expect(barrier.tryEnqueue('claude\n')).toBe(true)
      barrier.observeTypedInput('passphrase')
      vi.advanceTimersByTime(50)
      expect(barrier.state).toBe('timed_out')
      expect(writes).toEqual(['claude\n'])
    } finally {
      dispose()
      vi.useRealTimers()
    }
  })

  it('clears unsubmitted typeahead on ready, but not after a submitted line (e.g. answered rc question)', () => {
    vi.useFakeTimers()
    const readyMarker = '\x1b]777;orca-shell-ready\x07'

    // Answered rc-file prompt ("y" + Enter): no Ctrl-U when shell reaches ready.
    const answered = createBarrier(5_000)
    try {
      expect(answered.barrier.tryEnqueue('claude\n')).toBe(true)
      answered.barrier.observeTypedInput('y')
      answered.barrier.observeTypedInput('\r')
      answered.barrier.ingestSubprocessData(readyMarker)
      vi.advanceTimersByTime(250)
      expect(answered.barrier.state).toBe('ready')
      expect(answered.writes).toEqual(['claude\n'])
    } finally {
      answered.dispose()
    }

    // Unsubmitted typeahead ("hello"): kills typed line before injecting startup command.
    const unsubmitted = createBarrier(5_000)
    try {
      expect(unsubmitted.barrier.tryEnqueue('claude\n')).toBe(true)
      unsubmitted.barrier.observeTypedInput('y\rhello')
      unsubmitted.barrier.ingestSubprocessData(readyMarker)
      vi.advanceTimersByTime(250)
      expect(unsubmitted.barrier.state).toBe('ready')
      expect(unsubmitted.writes).toEqual([' \x15', 'claude\n'])
    } finally {
      unsubmitted.dispose()
      vi.useRealTimers()
    }
  })
})

it.each([
  { promptFirst: false, command: 'first\rsecond\r' },
  { promptFirst: true, command: 'first\rsecond\r' },
  { promptFirst: true, command: 'first\rif ($true) {\rsecond\r}\r' }
])(
  'holds pwsh cursor replies across app markers until the final startup input ($promptFirst, $command)',
  ({ promptFirst, command }) => {
    const { subprocess, writes, output } = recordingShell('/opt/pwsh')
    const session = new Session({
      sessionId: 'pwsh',
      cols: 80,
      rows: 24,
      subprocess,
      shellReadySupported: true
    })
    let display = ''
    session.attachClient({
      onData: (data) => {
        display += data
      },
      onExit: () => {}
    })
    try {
      if (!promptFirst) {
        session.writeStartupCommand(command)
      }
      output('profile\r\nPS> \x1b[0')
      output('6n\x1b]777;orca-shell-ready\x07')
      if (promptFirst) {
        session.writeStartupCommand(command)
      }
      const application = '\x1b]133;A\x07\x1b]133;B\x07\x1b]133;C\x07\x1b]133;D;0\x07'
      output(`\x1b[6n\x1b]133;C;orca-input-pending\x07${application}\r\nPS> \x9b6n\x1b]133;`)
      expect(session.shellStartupPending).toBe(true)
      output('C;orca-input-end\x07app\x1b[6n')
      expect(session.shellStartupPending).toBe(false)
      expect(writes).toEqual(['\x1b[2;5R', command, '\x1b[2;5R', '\x1b[3;5R'])
      expect(display).toBe(
        `profile\r\nPS> \x1b]133;C;orca-input-pending\x07${application}\r\nPS> \x1b]133;C;orca-input-end\x07app\x1b[6n`
      )
    } finally {
      session.dispose()
    }
  }
)
