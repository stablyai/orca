import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  assertThisDeviceTarget,
  thisDeviceTargetForSelector
} from './browser-tab-on-this-device-target'

const UBUNTU = 'runtime:wsl%3AUbuntu'
const COPY = 'runtime:wsl%3ACopy'
const ID = 'r1::/home/u/app'
const initialState = useAppStore.getInitialState()

const row = (hostId: typeof UBUNTU | typeof COPY) =>
  makeWorktree({
    id: ID,
    repoId: 'r1',
    path: '/home/u/app',
    instanceId: 'i1',
    hostId,
    identity: { key: 'wt2:local:i1', executionHostId: 'local', instanceId: 'i1' }
  })
const target = (thisDeviceSelector: string, worktreeId?: string) =>
  thisDeviceTargetForSelector(useAppStore.getState(), { thisDeviceSelector, worktreeId })

describe('the workspace a tab on this device opens in', () => {
  afterEach(() => useAppStore.setState(initialState, true))

  it('is the one host the selector names, or none', () => {
    useAppStore.setState({ worktreesByRepo: { r1: [row(UBUNTU)], again: [row(UBUNTU)] } })
    expect(target('identity:wt2:local:i1')).toEqual({ worktreeId: ID, executionHostId: UBUNTU })
    expect(() => target(`id:${ID}`, ID)).toThrow('selector_ambiguous')
    expect(() => target('path:/home/u/other')).toThrow('selector_not_found')

    useAppStore.setState({ worktreesByRepo: { r1: [row(UBUNTU), row(COPY)] } })
    expect(() => target(`id:${ID}`)).toThrow('selector_ambiguous')
    expect(target('identity:wt2:runtime%3Awsl%253ACopy:i1')).toEqual({
      worktreeId: ID,
      executionHostId: COPY
    })
  })

  it('is refused on a WSL host that has not connected since Orca started', () => {
    useAppStore.setState({
      worktreesByRepo: { r1: [row(UBUNTU)] },
      runtimeEnvironments: [
        {
          id: 'wsl:Ubuntu',
          name: 'Ubuntu',
          createdAt: 0,
          updatedAt: 0,
          lastUsedAt: null,
          runtimeId: null,
          endpoints: [],
          preferredEndpointId: '',
          orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 }
        }
      ]
    })
    expect(() =>
      assertThisDeviceTarget(useAppStore.getState(), { worktreeId: ID, executionHostId: UBUNTU })
    ).toThrow('WSL host is not running')
  })
})
