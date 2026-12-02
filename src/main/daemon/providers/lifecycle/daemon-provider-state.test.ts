// @orca-isolated-worker: installs a provider into module-global daemon, PTY-registry and PID-reader state.
import { expect, it } from 'vitest'
import { resolveAccountedDaemonPid } from '../../../memory/local-daemon-pid'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { installDaemonProvider } from './daemon-provider-state'

const endpoint = {
  socketPath: '/nonexistent/orca-test.sock',
  tokenPath: '/nonexistent/orca-test.token'
}

// Connecting needs a live daemon; only the connection result matters here.
class ConnectionStateAdapter extends DaemonPtyAdapter {
  constructor(private readonly connectedPid: number | null) {
    super(endpoint)
  }

  override getConnectedDaemonPid(): number | null {
    return this.connectedPid
  }
}

function degradedProvider(connectedPid: number | null): DegradedDaemonPtyProvider {
  return new DegradedDaemonPtyProvider({
    current: new ConnectionStateAdapter(connectedPid),
    legacy: [],
    fallback: new DaemonPtyAdapter(endpoint)
  })
}

it('accounts a degraded provider daemon on macOS only while it is connected', () => {
  installDaemonProvider(null, degradedProvider(4242))
  expect(resolveAccountedDaemonPid('darwin')).toBe(4242)

  installDaemonProvider(null, degradedProvider(null))
  expect(resolveAccountedDaemonPid('darwin')).toBeNull()
})
