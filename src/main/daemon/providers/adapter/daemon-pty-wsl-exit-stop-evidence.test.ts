// A WSL bridge exit tells the gate whether it may be a real distro stop: only one the guest shell
// reported itself (the daemon marks its cause) skips the confirm window.
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../wsl/daemon-wsl-passive-restore-hold', () => ({
  holdPassiveRestoreOfStoppedWslDistro: async () => {}
}))

import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { WslBridgeBootIdentity } from '../wsl/daemon-wsl-bridge-boot-identity'
import type { TerminalExitCause } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'

type ExitPayload = { code: number; incarnationId?: string; cause?: TerminalExitCause }

class ExitRoutingAdapter extends DaemonPtyAdapter {
  emit: (event: unknown) => void = () => {}

  route(): void {
    Object.assign(this, {
      client: {
        onEvent: (listener: (event: unknown) => void) => {
          this.emit = listener
          return () => {}
        },
        disconnect: () => {}
      }
    })
    this.setupEventRouting()
  }

  exit(sessionId: string, payload: ExitPayload): void {
    this.wslDistrosBySessionId.set(sessionId, 'Ubuntu')
    this.emit({ type: 'event', event: 'exit', sessionId, payload })
  }

  replaceIncarnation(sessionId: string, incarnationId: string): void {
    this.sessionIncarnations.set(sessionId, incarnationId)
  }
}

let adapter: ExitRoutingAdapter | null = null

afterEach(() => {
  adapter?.dispose()
  adapter = null
})

function wslBridgeAdapter() {
  const noteMayHaveStopped = vi.fn<(distro: string, options: { shellExit: boolean }) => void>()
  const routed = new ExitRoutingAdapter({
    socketPath: '/nonexistent',
    tokenPath: '/nonexistent',
    runtimeDir: '/nonexistent-runtime',
    // A list that omits the distro answers the verdict without waiting on a real wsl.exe.
    readRunningWslDistros: async () => ({ status: 'confirmed', distros: [] }),
    wslBridgeBootIdentity: new WslBridgeBootIdentity({
      isRunning: async () => false,
      readBootId: async () => null,
      noteMayHaveStopped
    })
  })
  adapter = routed
  routed.route()
  return { adapter: routed, noteMayHaveStopped }
}

const REPORTED: TerminalExitCause = { kind: 'exited', exitCode: 1, wslShellReportedExit: true }

it.each([
  ['a cause the guest shell reported', true, REPORTED],
  ['an exit with no shell report (a terminate)', false, { kind: 'exited', exitCode: 1 }],
  ['an older daemon with no cause', false, undefined]
] as const)('a bridge exit with %s notes shellExit=%s', (_label, shellExit, cause) => {
  const { adapter, noteMayHaveStopped } = wslBridgeAdapter()

  adapter.exit('session-1', { code: 1, ...(cause ? { cause } : {}) })

  expect(noteMayHaveStopped).toHaveBeenCalledWith('Ubuntu', { shellExit })
})

it.each([
  [true, REPORTED],
  [false, undefined]
] as const)('a stale incarnation exit notes shellExit=%s from its cause', (shellExit, cause) => {
  const { adapter, noteMayHaveStopped } = wslBridgeAdapter()
  adapter.replaceIncarnation('session-2', 'incarnation-new')

  adapter.exit('session-2', {
    code: 1,
    incarnationId: 'incarnation-old',
    ...(cause ? { cause } : {})
  })

  expect(noteMayHaveStopped).toHaveBeenCalledWith('Ubuntu', { shellExit })
})
