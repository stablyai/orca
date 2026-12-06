// With "WSL distros as hosts" off, Orca never connects a saved host itself; the user's Connect does.
import { expect, it, vi } from 'vitest'
import { ensureWslHostForRuntimeCall, type WslHostRuntimeCallPort } from './wsl-host-runtime-call'

const ENVIRONMENT_ID = 'wsl:ubuntu-58300'

function port(
  enabled: boolean,
  reachability: 'available' | 'unreachable' = 'unreachable',
  wake = false
) {
  const connect = vi.fn(async () => ({}))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields a reconnect reads
  const value = {
    record: { environmentId: ENVIRONMENT_ID, distro: 'Ubuntu' },
    connector: { reachability: async () => reachability, isSettling: () => false, connect },
    deps: { isEnabled: () => enabled, hasServerFiles: () => true, userDataPath: () => '/tmp' },
    removing: new Set<string>(),
    parked: new Set<string>(),
    // A launch's catalog read for a restored pane: the host's work is on screen.
    isVisible: () => true,
    readyGeneration: () => 0,
    wake
  } as unknown as WslHostRuntimeCallPort
  return { value, connect }
}

it('never connects a saved host for a call Orca makes on its own while the switch is off', async () => {
  const { value, connect } = port(false)
  await expect(ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)).rejects.toThrow(
    'The WSL host Ubuntu isn’t connected. Connect it in Settings → Remote Orca Servers.'
  )
  expect(connect).not.toHaveBeenCalled()
})

it('still serves a host the user already connected while the switch is off', async () => {
  const { value, connect } = port(false, 'available')
  await ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)
  expect(connect).not.toHaveBeenCalled()
})

it('connects a running host without booting it while the switch is on', async () => {
  const { value, connect } = port(true)
  await ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)
  expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true })
})

it('connects for a call the user made while the switch is off, as Connect would', async () => {
  const { value, connect } = port(false, 'unreachable', true)
  await ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)
  expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true })
})
