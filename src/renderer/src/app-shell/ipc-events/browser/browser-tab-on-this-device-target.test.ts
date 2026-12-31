import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  assertThisDeviceTarget,
  thisDeviceTargetForSelector,
  thisDeviceTargetForWslFolder
} from './browser-tab-on-this-device-target'

const UBUNTU = 'runtime:wsl%3AUbuntu'
const COPY = 'runtime:wsl%3ACopy'
const ID = 'r1::/home/u/app'
const initialState = useAppStore.getInitialState()

const row = (hostId: typeof UBUNTU | typeof COPY | 'ssh:box') =>
  makeWorktree({
    id: ID,
    repoId: 'r1',
    path: '/home/u/app',
    instanceId: 'i1',
    hostId,
    identity: { key: 'wt2:local:i1', executionHostId: 'local', instanceId: 'i1' }
  })
const wslHost = (distro: string) => ({
  id: `wsl:${distro}`,
  name: distro,
  createdAt: 0,
  updatedAt: 0,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [],
  preferredEndpointId: '',
  orcadDeployment: { kind: 'wsl' as const, distro, localPort: 1, remotePort: 2 }
})
const ready = (distro: string) => ({
  environmentId: `wsl:${distro}`,
  distro,
  state: 'ready' as const,
  detail: null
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
    expect(target('path:/home/u/app/')).toEqual({ worktreeId: ID, executionHostId: UBUNTU })

    // A paired computer's SSH workspace can have the same path.
    useAppStore.setState({ worktreesByRepo: { r1: [row(UBUNTU)], other: [row('ssh:box')] } })
    expect(() => target('path:/home/u/app')).toThrow('selector_ambiguous')

    useAppStore.setState({ worktreesByRepo: { r1: [row(UBUNTU), row(COPY)] } })
    expect(() => target(`id:${ID}`)).toThrow('selector_ambiguous')
    expect(target('identity:wt2:runtime%3Awsl%253ACopy:i1')).toEqual({
      worktreeId: ID,
      executionHostId: COPY
    })
  })

  it("is never the WSL host's folder when an SSH host has one with the same id", () => {
    const folder = (executionHostId: typeof UBUNTU | 'ssh:box') => ({
      id: 'f1',
      projectGroupId: 'g1',
      name: 'group',
      folderPath: '/srv/group',
      executionHostId,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 1,
      lastActivityAt: 0,
      createdAt: 1,
      updatedAt: 1
    })
    useAppStore.setState({ folderWorkspaces: [folder(UBUNTU), folder('ssh:box')] })
    expect(() => target('folder:f1')).toThrow('selector_ambiguous')
    useAppStore.setState({ folderWorkspaces: [folder(UBUNTU)] })
    expect(target('folder:f1')).toEqual({ worktreeId: 'folder:f1', executionHostId: UBUNTU })
  })

  it("is the innermost one around a Windows shell's distro folder, on that distro only", () => {
    const nested = { ...row(UBUNTU), id: 'r1::/home/u/app/wt', path: '/home/u/app/wt' }
    useAppStore.setState({
      worktreesByRepo: { r1: [row(COPY), row(UBUNTU), nested] },
      runtimeEnvironments: [wslHost('Ubuntu'), wslHost('Copy')],
      wslHostStatuses: { 'wsl:Ubuntu': ready('Ubuntu'), 'wsl:Copy': ready('Copy') }
    })
    const inFolder = (thisDeviceWslFolder: string, thisDeviceSelector?: string) =>
      thisDeviceTargetForWslFolder(useAppStore.getState(), {
        thisDeviceWslFolder,
        thisDeviceSelector
      })
    const app = { worktreeId: ID, executionHostId: UBUNTU }
    expect(inFolder('\\\\wsl.localhost\\ubuntu\\home\\u\\app')).toEqual(app)
    expect(inFolder('\\\\wsl$\\Ubuntu\\home\\u\\app\\src')).toEqual(app)
    expect(inFolder('\\\\wsl.localhost\\Ubuntu\\home\\u\\app\\wt\\src')).toEqual({
      ...app,
      worktreeId: nested.id
    })
    for (const other of ['Ubuntu\\home\\u\\app2', 'Copy\\home\\u', 'Debian\\home\\u\\app']) {
      expect(() => inFolder(`\\\\wsl.localhost\\${other}`)).toThrow('no workspace that contains')
    }
    // From another workspace's terminal: the folder's own first, else the terminal's.
    expect(inFolder('\\\\wsl.localhost\\Ubuntu\\home\\u\\app', 'id:x')).toEqual(app)
    expect(inFolder('\\\\wsl.localhost\\Ubuntu\\tmp', 'id:x')).toBeUndefined()
    // Its host may have workspaces this window doesn't list yet.
    useAppStore.setState({ wslHostStatuses: {} })
    expect(() => inFolder('\\\\wsl.localhost\\Ubuntu\\home\\u\\new', 'id:x')).toThrow(
      'WSL host is not running'
    )
    expect(inFolder('\\\\wsl.localhost\\Debian\\tmp', 'id:x')).toBeUndefined()
  })

  it('is refused on a WSL host that has not connected since Orca started', () => {
    useAppStore.setState({
      worktreesByRepo: { r1: [row(UBUNTU)] },
      runtimeEnvironments: [wslHost('Ubuntu')]
    })
    expect(() =>
      assertThisDeviceTarget(useAppStore.getState(), { worktreeId: ID, executionHostId: UBUNTU })
    ).toThrow('WSL host is not running')
  })
})
