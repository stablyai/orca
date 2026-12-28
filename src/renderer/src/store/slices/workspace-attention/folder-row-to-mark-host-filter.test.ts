// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import {
  makeFolderWorkspace,
  makeProjectGroup
} from '@/components/sidebar/workspace-creation/folder/folder-workspace-composer-submit-fixtures'
import {
  environment,
  publish,
  status
} from '@/components/sidebar/worktree-list/listing/host-status-test-fixtures'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { folderRowToMark } from './workspace-unread-flag-reads'

const INSTALLATION = '11111111-2222-4333-8444-555555555555'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl:Ubuntu'
})
const direct = toRuntimeExecutionHostId('direct')
const relayed = toRuntimeExecutionHostId(RELAYED)

afterEach(() => {
  setRelayedWslHosts([])
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each([
  ['relayed', [relayed, direct]],
  ['direct', [direct, relayed]]
])('marks the copy the host filter lists when the %s one comes first', (_first, order) => {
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
    runtimeEnvironmentCatalogHydrated: true,
    runtimeEnvironments: [environment('windows'), environment('direct')],
    projectGroups: order.map((executionHostId) => ({ ...makeProjectGroup(), executionHostId })),
    folderWorkspaces: order.map((executionHostId) =>
      makeFolderWorkspace({ id: 'notes', executionHostId })
    )
  })
  const live = status('direct')
  publish('direct', 1, {
    transport: 'ready',
    verification: 'verified',
    status: {
      ...live,
      runtimeId: 'rt-wsl',
      hostDescriptor: { ...live.hostDescriptor!, installationId: INSTALLATION }
    }
  })
  const markedHost = () =>
    folderRowToMark(useAppStore.getState(), 'folder:notes', 'notes')?.executionHostId

  expect(markedHost()).toBe(direct)
  useAppStore.setState({ visibleWorkspaceHostIds: [relayed] })
  expect(markedHost()).toBe(relayed)
})

it('keeps the other host’s unread flag when a Projects tab overrides the saved host', () => {
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'notes', executionHostId: 'local' }),
      makeFolderWorkspace({ id: 'notes', executionHostId: 'runtime:build' })
    ]
  })
  const state = useAppStore.getState()
  state.setWorkspaceHostScope('local')
  state.setSidebarHostOverride(['runtime:build'])
  const selected = useAppStore.getState()
  expect(folderRowToMark(selected, 'folder:notes', 'notes')?.executionHostId).toBe('runtime:build')
  expect(selected.workspaceHostScope).toBe('local')
  expect(selected.visibleWorkspaceHostIds).toEqual(['local'])
})
