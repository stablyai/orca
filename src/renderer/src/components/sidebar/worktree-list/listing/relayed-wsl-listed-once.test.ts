// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { toRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  makeFolderWorkspace,
  makeProjectGroup
} from '../../workspace-creation/folder/folder-workspace-composer-submit-fixtures'
import { repo, worktree } from '../grouping/worktree-list-groups-test-fixtures'
import { environment, publish, status } from './host-status-test-fixtures'
import { getVisibleWorktreeShortcutTargets } from './visible-worktrees'

const INSTALLATION = '11111111-2222-4333-8444-555555555555'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl:Ubuntu'
})
const direct = toRuntimeExecutionHostId('direct')
const relayed = toRuntimeExecutionHostId(RELAYED)

const publishDirect = (sequence: number, transport: 'ready' | 'disconnected') => {
  const live = status('direct')
  publish('direct', sequence, {
    transport,
    verification: transport === 'ready' ? 'verified' : 'unavailable',
    status: {
      ...live,
      runtimeId: 'rt-wsl',
      hostDescriptor: { ...live.hostDescriptor!, installationId: INSTALLATION }
    }
  })
}
const listed = () =>
  getVisibleWorktreeShortcutTargets()
    .map(({ id, executionHostId }) => `${executionHostId === direct ? 'direct' : 'relayed'} ${id}`)
    .sort()

beforeEach(() => {
  setRelayedWslHosts([
    {
      environmentId: RELAYED,
      pairedEnvironmentId: 'windows',
      pairedName: 'Windows PC',
      label: 'Ubuntu',
      distro: 'Ubuntu',
      relay: 'ready',
      installationId: INSTALLATION,
      runtimeId: 'rt-wsl'
    }
  ])
  useAppStore.setState({
    groupBy: 'repo',
    showSleepingWorkspaces: true,
    runtimeEnvironmentCatalogHydrated: true,
    runtimeEnvironments: [environment('windows'), environment('direct')],
    repos: [relayed, direct].map((executionHostId) => ({ ...repo, executionHostId })),
    projectGroups: [relayed, direct].map((executionHostId) => ({
      ...makeProjectGroup(),
      executionHostId
    })),
    folderWorkspaces: [relayed, direct].map((executionHostId) =>
      makeFolderWorkspace({ id: 'notes', executionHostId })
    ),
    worktreesByRepo: {
      [repo.id]: [
        { ...worktree, hostId: relayed, id: 'both' },
        { ...worktree, hostId: direct, id: 'both' },
        { ...worktree, hostId: relayed, id: 'only-relayed' }
      ]
    }
  })
  publishDirect(1, 'ready')
})

afterEach(() => {
  setRelayedWslHosts([])
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('lists a server reached both ways once, and by its relay again when the direct link drops', () => {
  expect(listed()).toEqual(['direct both', 'direct folder:notes', 'relayed only-relayed'])

  publishDirect(2, 'disconnected')
  expect(listed()).toEqual([
    'direct both',
    'direct folder:notes',
    'relayed both',
    'relayed folder:notes',
    'relayed only-relayed'
  ])
})

it('keeps the relayed copy when a host filter leaves the direct one out', () => {
  useAppStore.setState({ visibleWorkspaceHostIds: [relayed] })
  expect(listed()).toEqual(['relayed both', 'relayed folder:notes', 'relayed only-relayed'])
})

it('keeps a workspace active or open in a file through the relay listed beside its direct copy', () => {
  useAppStore.setState({ activeWorktreeId: 'both', activeWorkspaceExecutionHostId: relayed })
  expect(listed()).toContain('relayed both')

  useAppStore.setState({ activeWorktreeId: null, activeWorkspaceExecutionHostId: null })
  expect(listed()).not.toContain('relayed both')

  useAppStore.setState({
    openFiles: [
      makeOpenFile({ id: '/notes.md', worktreeId: 'both', runtimeEnvironmentId: RELAYED })
    ]
  })
  expect(listed()).toContain('relayed both')
})
