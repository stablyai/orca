// A New Terminal on a saved WSL host waiting on the user's Connect (WSL hosts off) connects it first.
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { startStoppedWslHostForUserAct } from './wsl-host-user-start'

const connect = vi.hoisted(() =>
  vi.fn(async (_environmentId: string, _failure: string | null) => true)
)
vi.mock('@/components/status-bar/host-connections/runtime-environment-explicit-connect', () => ({
  connectRuntimeHostAndReloadProjects: connect
}))

afterEach(() => {
  connect.mockClear()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function seed(settingOn: boolean): void {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selectors read only this setting
    settings: { experimentalWslHosts: settingOn } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selectors read only id and orcadDeployment
    runtimeEnvironments: [
      { id: 'wsl-1', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } }
    ] as never,
    wslHostStatuses: {}
  })
}

it('connects a host waiting on the user’s Connect before the New Terminal opens', async () => {
  seed(false)
  expect(await startStoppedWslHostForUserAct('wsl-1')).toBe(true)
  expect(connect).toHaveBeenCalledExactlyOnceWith('wsl-1', expect.any(String))
})

it('leaves the host to the call itself while WSL hosts are on', async () => {
  seed(true)
  expect(await startStoppedWslHostForUserAct('wsl-1')).toBe(true)
  expect(connect).not.toHaveBeenCalled()
})
