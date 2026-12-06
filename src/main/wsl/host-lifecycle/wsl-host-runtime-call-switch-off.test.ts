// With "WSL distros as hosts" off, no runtime call makes a saved host's first connect this session,
// whatever it is; once the host reached Ready, calls reconnect it as before.
import { expect, it, vi } from 'vitest'
import { ensureWslHostForRuntimeCall, type WslHostRuntimeCallPort } from './wsl-host-runtime-call'

const ENVIRONMENT_ID = 'wsl:ubuntu-58300'
const BY_HAND = 'The WSL host Ubuntu isn’t connected. Connect it in Settings → Remote Orca Servers.'

function port(
  enabled: boolean,
  call: {
    reachability?: 'available' | 'unreachable'
    wake?: boolean
    background?: boolean
    ready?: number
  } = {}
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
    wake: call.wake,
    background: call.background
  } as unknown as WslHostRuntimeCallPort
  return { value, connect }
}

it.each([
  ['a launch catalog load (repo.list, session.tabs.list)', {}],
  ['a terminal create (New Terminal)', {}],
  ['a doc preview read, which always asks to wake', { wake: true }],
  ['a background poll (git.status)', { background: true }]
])('refuses %s before the user connects the host while the switch is off', async (_call, call) => {
  const { value, connect } = port(false, call)
  await expect(ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)).rejects.toThrow(BY_HAND)
  expect(connect).not.toHaveBeenCalled()
})

it('reconnects a host that reached Ready this session after it drops, as before', async () => {
  const { value, connect } = port(false, { background: true, ready: 1 })
  await ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)
  expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true })
})

it('still serves a host that is already connected', async () => {
  const { value, connect } = port(false, { reachability: 'available' })
  await ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)
  expect(connect).not.toHaveBeenCalled()
})

it('connects a running host without booting it while the switch is on', async () => {
  const { value, connect } = port(true)
  await ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)
  expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true })
})
