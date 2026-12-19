// With "WSL distros as hosts" off, no runtime call makes a saved host's first connect this session,
// whatever it is; once the host reached Ready, calls reconnect it as before.
import { beforeEach, expect, it, vi } from 'vitest'
import { ensureWslHostForRuntimeCall, type WslHostRuntimeCallPort } from './wsl-host-runtime-call'
import {
  forgetWslHostSwitchOffStateRead,
  resetWslHostSwitchOffStateReadsForTests,
  takeWslHostSwitchOffStateRead
} from './wsl-host-switch-off-gate'

beforeEach(() => resetWslHostSwitchOffStateReadsForTests())

const ENVIRONMENT_ID = 'wsl:ubuntu-58300'
const BY_HAND =
  'The WSL host Ubuntu isn’t connected. Connect it in Settings → Remote Quibo Servers.'

function port(
  enabled: boolean,
  call: {
    reachability?: 'available' | 'unreachable' | 'stopped'
    wake?: boolean
    background?: boolean
    ready?: number
    environmentId?: string
  } = {}
) {
  const connect = vi.fn(async () => ({}))
  const reachability = vi.fn(async () => call.reachability ?? 'unreachable')
  const publishStopped = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields a reconnect reads
  const value = {
    record: { environmentId: call.environmentId ?? ENVIRONMENT_ID, distro: 'Ubuntu' },
    connector: {
      reachability,
      isSettling: () => false,
      connect
    },
    deps: {
      isEnabled: () => enabled,
      hasServerFiles: () => true,
      userDataPath: () => '/tmp',
      deferUntilRunning: () => {}
    },
    retireConnectionChange: () => {},
    publishStopped,
    removing: new Set<string>(),
    parked: new Set<string>(),
    // The restored workspace's host: its work is on screen.
    isVisible: () => true,
    readyGeneration: () => call.ready ?? 0,
    wake: call.wake,
    background: call.background
  } as unknown as WslHostRuntimeCallPort
  return { value, connect, reachability, publishStopped }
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
  expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true, background: true })
})

it('still serves a host that is already connected', async () => {
  const { value, connect } = port(false, { reachability: 'available', ready: 1 })
  await ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)
  expect(connect).not.toHaveBeenCalled()
})

it('connects a running host without booting it while the switch is on', async () => {
  const { value, connect } = port(true)
  await ensureWslHostForRuntimeCall(ENVIRONMENT_ID, value)
  expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', { noBoot: true, background: true })
})

it('reads the distro once per host, not on every refused call', async () => {
  const environmentId = 'wsl:once-58300'
  const { value, connect, reachability } = port(false, { environmentId })
  await expect(ensureWslHostForRuntimeCall(environmentId, value)).rejects.toThrow(BY_HAND)
  await expect(ensureWslHostForRuntimeCall(environmentId, value)).rejects.toThrow(BY_HAND)
  expect(reachability).toHaveBeenCalledTimes(1)
  expect(connect).not.toHaveBeenCalled()
})

it('offers Start for a never-connected host whose distro is stopped', async () => {
  const environmentId = 'wsl:stopped-58300'
  const { value, connect, publishStopped } = port(false, { environmentId, reachability: 'stopped' })
  await expect(ensureWslHostForRuntimeCall(environmentId, value)).rejects.toThrow('stopped')
  expect(publishStopped).toHaveBeenCalledOnce()
  expect(connect).not.toHaveBeenCalled()
})

it('reads a removed host afresh if it is added again', () => {
  expect(takeWslHostSwitchOffStateRead('wsl:readd-58300')).toBe(true)
  expect(takeWslHostSwitchOffStateRead('wsl:readd-58300')).toBe(false)
  forgetWslHostSwitchOffStateRead('wsl:readd-58300')
  expect(takeWslHostSwitchOffStateRead('wsl:readd-58300')).toBe(true)
})
