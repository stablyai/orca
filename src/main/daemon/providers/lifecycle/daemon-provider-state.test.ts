import { expect, it } from 'vitest'
import { resolveAccountedDaemonPid } from '../../../memory/local-daemon-pid'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { installDaemonProvider } from './daemon-provider-state'

function degradedProvider(connectedPid: number | null): DegradedDaemonPtyProvider {
  const current = { getConnectedDaemonPid: () => connectedPid } as unknown as DaemonPtyAdapter
  return Object.assign(Object.create(DegradedDaemonPtyProvider.prototype), { current })
}

it('accounts a degraded provider daemon on macOS only while it is connected', () => {
  installDaemonProvider(null, degradedProvider(4242))
  expect(resolveAccountedDaemonPid('darwin')).toBe(4242)

  installDaemonProvider(null, degradedProvider(null))
  expect(resolveAccountedDaemonPid('darwin')).toBeNull()
})
