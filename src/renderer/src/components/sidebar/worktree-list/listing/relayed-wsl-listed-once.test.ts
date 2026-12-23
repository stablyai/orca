// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createUnreadBadgeCountSelector } from '@/attention/unread/unread-badge-count-selector'
import { readRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
import { useAppStore } from '@/store'
import { decideWebSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/tracking/tracking-decisions'
import { createWebSessionTabsSnapshotPatch } from '@/runtime/web-session-tabs-sync/snapshots/snapshot-api'
import { applyWebSessionTabsStorePatch } from '@/runtime/web-session-tabs-sync/snapshots/store-patch'
import {
  LEAF_ID,
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { markHydratedBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { folderRowToMark } from '@/store/slices/workspace-attention/workspace-unread-flag-reads'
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

const publishDirect = (
  sequence: number,
  transport: 'ready' | 'disconnected',
  runtimeId = 'rt-wsl'
) => {
  const live = status('direct')
  publish('direct', sequence, {
    transport,
    verification: transport === 'ready' ? 'verified' : 'unavailable',
    status: {
      ...live,
      runtimeId,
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
  resetWebSessionTabsSyncTestState()
  setRelayedWslHosts([])
  useAppStore.setState(
    {
      ...useAppStore.getInitialState(),
      remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({})
    },
    true
  )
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

it('does not bring the relayed copy back for the server tabs both routes publish', () => {
  const applyFrame = (environmentId: string, snapshotVersion: number) => {
    const frame = makeSnapshot(
      [
        {
          type: 'terminal',
          id: `shell::${LEAF_ID}`,
          parentTabId: 'shell',
          leafId: LEAF_ID,
          title: 'Shell',
          status: 'ready',
          terminal: 'term-1',
          isActive: true
        },
        {
          type: 'agent-session',
          id: 'structured-agent-session-1',
          sessionId: '1',
          agent: 'claude',
          title: 'Chat',
          isActive: false
        },
        {
          type: 'file',
          id: 'file-1',
          title: 'a.ts',
          filePath: '/home/dev/a.ts',
          relativePath: 'a.ts',
          language: 'typescript',
          isDirty: false,
          isActive: false
        },
        {
          type: 'browser',
          id: 'page-1',
          title: 'Docs',
          browserWorkspaceId: 'page-1',
          browserPageId: 'page-1',
          url: 'https://example.com',
          loading: false,
          canGoBack: false,
          canGoForward: false,
          isActive: false
        }
      ],
      { worktree: 'both', snapshotVersion }
    )
    const decision = decideWebSessionTabsSnapshot(frame, environmentId)
    expect(decision.apply).toBe(true)
    applyWebSessionTabsStorePatch(createWebSessionTabsSnapshotPatch(frame, environmentId), {
      frames: [{ environmentId, worktreeId: 'both', source: frame, decision }]
    })
  }
  const once = ['direct both', 'direct folder:notes', 'relayed only-relayed']

  applyFrame('direct', 1)
  expect(listed()).toEqual(once)
  applyFrame(RELAYED, 2)
  // The relayed frame did restamp the shared tabs.
  expect(
    useAppStore.getState().unifiedTabsByWorktree.both?.map((tab) => tab.executionHostId)
  ).toContain(relayed)
  expect(listed()).toEqual(once)
  applyFrame('direct', 3)
  expect(listed()).toEqual(once)
})

it('keeps both copies while the direct route does not name its server process', () => {
  publishDirect(2, 'ready', '')
  expect(listed()).toContain('relayed both')
})

it('raises unread on the folder row that is listed', () => {
  expect(folderRowToMark(useAppStore.getState(), 'folder:notes', 'notes')?.executionHostId).toBe(
    direct
  )
})

it("counts another device's unread parent once, as listed, above a child both routes reach", () => {
  const parent = {
    ...worktree,
    id: 'parent',
    instanceId: 'inst-parent',
    isUnread: true,
    creatorProvenance: { kind: 'host' as const }
  }
  const child = {
    ...worktree,
    id: 'child',
    instanceId: 'inst-child',
    creatorProvenance: { kind: 'paired-device' as const, deviceId: 'dev-me' }
  }
  // As in the app, only the direct route is a paired environment, so only it has a pairing.
  useAppStore
    .getState()
    .setRuntimeEnvironments([environment('windows'), environment('direct', 'dev-me')])
  useAppStore.setState({
    hideWorkspacesFromOtherDevices: true,
    folderWorkspaces: [],
    worktreesByRepo: {
      [repo.id]: [parent, child].flatMap((row) => [
        { ...row, hostId: relayed, runtimeOwnerEnvironmentId: RELAYED },
        { ...row, hostId: direct, runtimeOwnerEnvironmentId: 'direct' }
      ])
    },
    worktreeLineageById: {
      child: {
        worktreeId: 'child',
        parentWorktreeId: 'parent',
        worktreeInstanceId: 'inst-child',
        parentWorktreeInstanceId: 'inst-parent',
        origin: 'manual',
        capture: { source: 'manual-action', confidence: 'explicit' },
        createdAt: 1
      }
    }
  })
  const state = useAppStore.getState()
  const copies = readRelayedWslCopies(state, state.runtimeStatusByEnvironmentId)

  expect(listed()).toEqual(['direct child', 'direct parent'])
  expect(createUnreadBadgeCountSelector()(state, copies)).toBe(1)
})
