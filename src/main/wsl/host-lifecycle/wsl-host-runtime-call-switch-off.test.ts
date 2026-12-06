// With "WSL distros as hosts" off, a background call never makes a saved host's first connect;
// the user's own calls still connect a running distro without booting it.
import { expect, it, vi } from 'vitest'
import { ensureWslHostForRuntimeCall, type WslHostRuntimeCallPort } from './wsl-host-runtime-call'

const ENVIRONMENT_ID = 'wsl:ubuntu-58300'

function port(
  enabled: boolean,
  call: { reachability?: 'available' | 'unreachable'; background?: boolean; ready?: number } = {}
) {
  const connect = vi.fn(async () => ({}))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields a reconnect reads
  const value = {
    record: { environmentId: ENVIRONMENT_ID, distro: 'Ubuntu' },
    connector: {
      reachability: async () => call.reachability ?? 'unreachable',
      isSettling: () => false,
      connect
    },
    deps: { isEnabled: () => enabled, hasServerFiles: () => true, userDataPath: () => '/tmp' },
    removing: new Set<string>(),
    parked: new Set<string>(),
    // The restored workspace's host: its work is on screen.
    isVisible: () => true,
    readyGeneration: () => call.ready ?? 0,
    background: call.background
  } as unknown as WslHostRuntimeCallPort
  return { value, connect }
}

it('never makes a first connect for a background call while the switch is off', async () => {
  const { value, connect } = port(false, { background: true })
  await expect(ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)).rejects.toThrow(
    'The WSL host Ubuntu isn’t connected. Connect it in Settings → Remote Orca Servers.'
  )
  expect(connect).not.toHaveBeenCalled()
})

it('connects for the user’s own call, such as New Terminal, while the switch is off', async () => {
  const { value, connect } = port(false)
  await ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)
  expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true })
})

it('reconnects a host connected this session for a background call, as before', async () => {
  const { value, connect } = port(false, { background: true, ready: 1 })
  await ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)
  expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true })
})

it('still serves a host that is already connected while the switch is off', async () => {
  const { value, connect } = port(false, { reachability: 'available', background: true })
  await ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)
  expect(connect).not.toHaveBeenCalled()
})

it('connects a running host for a background call while the switch is on', async () => {
  const { value, connect } = port(true, { background: true })
  await ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)
  expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true })
})
