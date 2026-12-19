import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as pty from 'node-pty'
import type { ProcessTableRow } from '../../../shared/process-observation/tables/process-table-snapshot'
import { parseLineEditorState } from '../../../shared/terminal/pty/native-process/pty-slave-line-discipline-echo'
import { PtyStartupIngress } from '../../../shared/terminal/pty/ingress/pty-startup-ingress'
import { createLocalPtyShellReadinessSession } from '../../providers/local-pty/local-pty-shell-readiness-session'
import {
  STARTUP_COMMAND_READY_MAX_WAIT_MS,
  writeStartupCommandWhenShellReady
} from '../../providers/local-pty/local-pty-shell-ready-startup-command'
import type { LocalPtyLaunchPlan } from '../../providers/local-pty/local-pty-launch-plan'
import {
  classifyShellForeground,
  gateStartupCommandOnTimeout,
  STARTUP_COMMAND_HOLD_MAX_MS,
  type ShellForegroundOwnership,
  type ShellForegroundProbe
} from './shell-startup-timeout-gate'

const STTY_ZLE_PROMPT = `lflags: -icanon isig iexten -echo echoe -echok echoke -echonl echoctl
cchars: erase = ^?; intr = ^C; kill = ^U; lnext = <undef>; min = 1;`
const STTY_FISH_PROMPT = `lflags: -icanon isig -iexten -echo echoe -echok echoke -echonl echoctl
cchars: erase = ^?; intr = ^C; kill = ^U; lnext = ^V;`
const STTY_CANONICAL_ECHO = `lflags: icanon isig iexten echo echoe -echok echoke -echonl echoctl
cchars: erase = ^?; intr = ^C; kill = ^U; lnext = ^V;`
const STTY_PASSWORD_PROMPT = `lflags: icanon isig iexten -echo echoe -echok echoke -echonl echoctl
cchars: erase = ^?; intr = ^C; kill = ^U; lnext = ^V;`
const STTY_OMZ_READ_K = `lflags: -icanon isig iexten echo echoe -echok echoke -echonl echoctl
cchars: erase = ^?; intr = ^C; kill = ^U; lnext = ^V;`

function row(
  partial: Partial<ProcessTableRow> & Pick<ProcessTableRow, 'stat' | 'command'>
): ProcessTableRow {
  return { pid: 100, ppid: 99, pgid: 100, tpgid: 100, ...partial }
}

describe('classifyShellForeground + parseLineEditorState', () => {
  it('holds non-shell prompts and canonical/echoing shell reads, and allows interactive shell prompts', () => {
    expect(
      classifyShellForeground(
        [row({ stat: 'Ss+', command: '(login)' })],
        parseLineEditorState(STTY_CANONICAL_ECHO)
      )
    ).toEqual({ owned: false, foreground: 'login', reason: 'non_shell_foreground' })

    expect(
      classifyShellForeground(
        [row({ stat: 'S+', command: '/usr/libexec/ssh-askpass' })],
        parseLineEditorState(STTY_PASSWORD_PROMPT)
      )
    ).toEqual({ owned: false, foreground: 'ssh-askpass', reason: 'non_shell_foreground' })

    expect(
      classifyShellForeground(
        [row({ stat: 'Ss+', command: '-/bin/zsh -l' })],
        parseLineEditorState(STTY_CANONICAL_ECHO)
      )
    ).toEqual({ owned: false, foreground: 'zsh', reason: 'shell_reading_input' })

    expect(
      classifyShellForeground(
        [row({ stat: 'Ss+', command: '-/bin/zsh -l' })],
        parseLineEditorState(STTY_PASSWORD_PROMPT)
      )
    ).toEqual({ owned: false, foreground: 'zsh', reason: 'shell_reading_input' })

    expect(
      classifyShellForeground(
        [row({ stat: 'Ss+', command: '-/bin/zsh -l' })],
        parseLineEditorState(STTY_OMZ_READ_K)
      )
    ).toEqual({ owned: false, foreground: 'zsh', reason: 'shell_reading_input' })

    expect(
      classifyShellForeground(
        [
          row({ pid: 100, stat: 'Ss+', command: '-/bin/zsh -l' }),
          row({ pid: 101, ppid: 100, stat: 'S+', command: 'sleep 20' })
        ],
        parseLineEditorState(STTY_CANONICAL_ECHO)
      )
    ).toEqual({ owned: false, foreground: 'sleep', reason: 'non_shell_foreground' })

    expect(
      classifyShellForeground(
        [
          row({ pid: 90, stat: 'Ss', command: '/usr/bin/login -flpq user' }),
          row({ pid: 100, ppid: 90, stat: 'Ss+', command: '-/bin/zsh -l' })
        ],
        parseLineEditorState(STTY_ZLE_PROMPT)
      )
    ).toEqual({ owned: true, atShellPrompt: true })

    expect(
      classifyShellForeground(
        [row({ stat: 'Ss+', command: '/opt/homebrew/bin/fish -l' })],
        parseLineEditorState(STTY_FISH_PROMPT)
      )
    ).toEqual({ owned: true, atShellPrompt: true })

    // A PTY relay exec'd over the shell, or a full-screen program, holds the PTY raw and quiet: send as on main.
    expect(
      classifyShellForeground(
        [row({ stat: 'Ss+', command: 'python3 relay.py' })],
        parseLineEditorState(STTY_FISH_PROMPT)
      )
    ).toEqual({ owned: true, atShellPrompt: false })

    // ps or stty unusable: unknown, so the caller sends as it did before the gate.
    expect(classifyShellForeground(null, parseLineEditorState(STTY_ZLE_PROMPT))).toBeNull()
    expect(
      classifyShellForeground([row({ stat: 'Ss+', command: '(login)' })], 'unavailable')
    ).toBeNull()
  })
})

describe('gateStartupCommandOnTimeout', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function gate(probe: ShellForegroundProbe) {
    const calls: string[] = []
    const handle = gateStartupCommandOnTimeout({
      rootPid: 1,
      slavePath: '/dev/ttys001',
      probe,
      onReady: () => calls.push('ready'),
      onHeld: () => calls.push('held'),
      onExpired: () => calls.push('expired')
    })
    return { calls, handle }
  }

  it('sends when the probe cannot tell or fails', async () => {
    const unknown = gate(async () => null)
    const failed = gate(() => Promise.reject(new Error('ps: not found')))
    await Promise.resolve()
    await Promise.resolve()
    expect(unknown.calls).toEqual(['ready'])
    expect(failed.calls).toEqual(['ready'])
  })

  it('keeps holding when a probe fails after the first', async () => {
    vi.useFakeTimers()
    let probes = 0
    const held = gate(async () => {
      probes += 1
      if (probes > 1) {
        throw new Error('ps: resource busy')
      }
      return { owned: false, foreground: 'login', reason: 'non_shell_foreground' }
    })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(held.calls).toEqual(['held'])
    held.handle?.cancel()
  })

  it('expires once after the hold window and stops probing', async () => {
    vi.useFakeTimers()
    let probes = 0
    const held = gate(async () => {
      probes += 1
      return { owned: false, foreground: 'login', reason: 'non_shell_foreground' }
    })
    await vi.advanceTimersByTimeAsync(STARTUP_COMMAND_HOLD_MAX_MS - 2_000)
    expect(held.calls).toEqual(['held'])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(held.calls).toEqual(['held', 'expired'])
    const probesAtExpiry = probes
    await vi.advanceTimersByTimeAsync(60_000)
    expect(probes).toBe(probesAtExpiry)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('expires on elapsed time even when probes are slow, and ignores a probe that lands after expiry', async () => {
    vi.useFakeTimers()
    const startedAt = Date.now()
    // Each fake-timer probe takes 1.5 s; the one in flight at the deadline would report the shell owning the PTY.
    const slow = gate(
      () =>
        new Promise<ShellForegroundOwnership>((resolve) => {
          const settle = (): void =>
            resolve(
              Date.now() - startedAt >= 119_000
                ? { owned: true }
                : { owned: false, foreground: 'login', reason: 'non_shell_foreground' }
            )
          setTimeout(settle, 1_500)
        })
    )
    await vi.advanceTimersByTimeAsync(STARTUP_COMMAND_HOLD_MAX_MS)
    expect(slow.calls).toEqual(['held', 'expired'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(slow.calls).toEqual(['held', 'expired'])
  })

  it('ignores a probe that resolves after cancel', async () => {
    let resolveProbe: (value: ShellForegroundOwnership) => void = () => {}
    const pending = gate(
      () =>
        new Promise((resolve) => {
          resolveProbe = resolve
        })
    )
    pending.handle?.cancel()
    resolveProbe({ owned: true })
    await Promise.resolve()
    await Promise.resolve()
    expect(pending.calls).toEqual([])
  })
})

function createLocalPtyHarness(probe: ShellForegroundProbe) {
  const writes: string[] = []
  const dataListeners = new Set<(data: string) => void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only pid, write, and onData are touched by the readiness session.
  const proc = {
    pid: 7777,
    write: (data: string) => {
      writes.push(data)
    },
    onData: (cb: (data: string) => void) => {
      dataListeners.add(cb)
      return { dispose: () => dataListeners.delete(cb) }
    }
  } as unknown as pty.IPty

  const startupIngress = new PtyStartupIngress({
    write: (data) => proc.write(data),
    onEmission: () => {}
  })

  const session = createLocalPtyShellReadinessSession({
    id: 'local-gate-1',
    spawn: { cols: 80, rows: 24, command: 'echo LOCAL_SECRET' },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the readiness session reads only these plan fields.
    plan: {
      shellPath: '/bin/zsh',
      effectiveCwd: '/tmp',
      shellReadyLaunch: { args: ['-l'], env: {}, supportsReadyMarker: true }
    } as unknown as LocalPtyLaunchPlan,
    env: {},
    proc,
    startupIngress,
    probeShellForeground: probe
  })

  writeStartupCommandWhenShellReady(
    session.shellReadyPromise,
    proc,
    'echo LOCAL_SECRET',
    (cleanup) => session.setStartupCommandCleanup(cleanup)
  )

  return {
    session,
    writes,
    emitData: (data: string) => {
      session.acceptData(data)
      for (const listener of dataListeners) {
        listener(data)
      }
    }
  }
}

describe('local-pty startup-command foreground gate', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('holds on login: and drops the command when the hold expires', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const login = createLocalPtyHarness(async () => ({
      owned: false,
      foreground: 'login',
      reason: 'non_shell_foreground'
    }))
    await vi.advanceTimersByTimeAsync(
      STARTUP_COMMAND_READY_MAX_WAIT_MS + STARTUP_COMMAND_HOLD_MAX_MS
    )
    expect(login.writes).toEqual([])
    expect(warn.mock.calls.map(([event]) => event)).toEqual([
      '[pty] startup-command-held',
      '[pty] startup-command-held-expired'
    ])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(login.writes).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
    expect(JSON.stringify(warn.mock.calls)).not.toContain('LOCAL_SECRET')
    warn.mockRestore()
  })

  it('sends after rc read clears, sends when the shell owns the foreground, handles a late marker once, and drops cleanly on exit', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    // 2. rc read -> becomes shell -> written once.
    let rcState: ShellForegroundOwnership = {
      owned: false,
      foreground: 'zsh',
      reason: 'shell_reading_input'
    }
    const rcRead = createLocalPtyHarness(async () => rcState)
    await vi.advanceTimersByTimeAsync(STARTUP_COMMAND_READY_MAX_WAIT_MS + 500)
    expect(rcRead.writes).toEqual([])
    // A proven shell prompt clears typed-ahead text first; a raw program (readyShell below) gets no clear.
    rcState = { owned: true, atShellPrompt: true }
    await vi.advanceTimersByTimeAsync(3_000)
    expect(rcRead.writes).toEqual([' \x15echo LOCAL_SECRET\r'])
    rcRead.session.prepareForExit()

    // 3. no marker, shell in foreground at timeout -> written.
    const readyShell = createLocalPtyHarness(async () => ({ owned: true }))
    await vi.advanceTimersByTimeAsync(STARTUP_COMMAND_READY_MAX_WAIT_MS + 500)
    expect(readyShell.writes).toEqual(['echo LOCAL_SECRET\r'])
    readyShell.session.prepareForExit()

    // 4. late marker while held -> written once.
    let lateState: ShellForegroundOwnership = {
      owned: false,
      foreground: 'sleep',
      reason: 'non_shell_foreground'
    }
    const lateMarker = createLocalPtyHarness(async () => lateState)
    await vi.advanceTimersByTimeAsync(STARTUP_COMMAND_READY_MAX_WAIT_MS + 500)
    expect(lateMarker.writes).toEqual([])
    lateMarker.emitData('\x1b]777;orca-shell-ready\x07')
    await vi.advanceTimersByTimeAsync(500)
    expect(lateMarker.writes).toEqual(['echo LOCAL_SECRET\r'])
    lateState = { owned: true }
    await vi.advanceTimersByTimeAsync(5_000)
    expect(lateMarker.writes).toEqual(['echo LOCAL_SECRET\r'])
    lateMarker.session.prepareForExit()

    // 5. exit while held -> never written, zero leaked timers.
    let exitProbeCalls = 0
    let exitState: ShellForegroundOwnership = {
      owned: false,
      foreground: 'login',
      reason: 'non_shell_foreground'
    }
    const exited = createLocalPtyHarness(async () => {
      exitProbeCalls += 1
      return exitState
    })
    await vi.advanceTimersByTimeAsync(STARTUP_COMMAND_READY_MAX_WAIT_MS + 500)
    expect(exited.writes).toEqual([])
    exited.session.prepareForExit()
    const callsAtExit = exitProbeCalls
    exitState = { owned: true }
    await vi.advanceTimersByTimeAsync(10_000)
    expect(exited.writes).toEqual([])
    expect(exitProbeCalls).toBe(callsAtExit)
    expect(vi.getTimerCount()).toBe(0)
  })
})
