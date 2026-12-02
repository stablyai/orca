// @orca-isolated-worker: installs a provider into module-global daemon, PTY-registry and PID-reader state.
import { expect, it } from 'vitest'
import { resolveAccountedDaemonPid } from '../../../memory/local-daemon-pid'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { installDaemonProvider } from './daemon-provider-state'

function degradedProvider(connectedPid: number | null): DegradedDaemonPtyProvider {
  const listen = () => () => {}
  const fallback = { onData: listen, onExit: listen } as unknown as IPtyProvider
  // A real adapter needs a live daemon client; only its connection state matters here.
  const current = {
    ...fallback,
    getConnectedDaemonPid: () => connectedPid
  } as unknown as DaemonPtyAdapter
  return new DegradedDaemonPtyProvider({ current, legacy: [], fallback })
}

it('accounts a degraded provider daemon on macOS only while it is connected', () => {
  installDaemonProvider(null, degradedProvider(4242))
  expect(resolveAccountedDaemonPid('darwin')).toBe(4242)

  installDaemonProvider(null, degradedProvider(null))
  expect(resolveAccountedDaemonPid('darwin')).toBeNull()
})
