import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import { DaemonPtyInventoryObservation } from '../daemon/providers/adapter/daemon-pty-inventory-observation'
import type { SessionInfo } from '../daemon/protocol/daemon-session-info'
import { getFolderWorkspaceInstanceId } from '../ipc/worktrees/folder-workspace-model'
import {
  hydrateLocalPtyRegistryAtBoot,
  recoverIncompleteLocalPtyRegistry
} from './hydrate-local-pty-registry'
import { listRegisteredPtys, unregisterPty } from './pty-registry'

const daemon = vi.hoisted(() => ({
  provider: {},
  listSessions: vi.fn(),
  observeConnectedSessions: vi.fn()
}))
vi.mock('../daemon/providers/lifecycle/daemon-provider-state', () => ({
  getDaemonProvider: () => daemon.provider
}))
vi.mock('../daemon/providers/lifecycle/daemon-provider-routing', () => ({
  getAllDaemonAdapters: () => [daemon]
}))
vi.mock('../workspaces/catalog/repo-worktrees', () => ({
  listLocalRepoWorktreeGraphStrict: () => {
    throw new Error('The folder fixture must not enumerate Git worktrees')
  }
}))

const repo: Repo = {
  id: 'fixture-folder-project',
  path: '/fixture/folder',
  displayName: 'Fixture folder',
  badgeColor: '',
  addedAt: 0,
  kind: 'folder'
}
const retainedWorkspace = getFolderWorkspaceInstanceId(repo, 'retained')
const absentWorkspace = getFolderWorkspaceInstanceId(repo, 'absent')
const retained = `${retainedWorkspace}@@retained`
const retired = `${retainedWorkspace}@@retired`
const absent = `${absentWorkspace}@@absent`
const localMeta: WorktreeMeta = {
  hostId: 'local',
  displayName: '',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

function row(sessionId: string, incarnationId?: string): SessionInfo {
  return {
    sessionId,
    ...(incarnationId ? { incarnationId } : {}),
    state: 'running',
    shellState: 'ready',
    isAlive: true,
    pid: null,
    cwd: null,
    rows: 24,
    cols: 80,
    createdAt: 0
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const id of [retained, retired, absent]) {
    unregisterPty(id)
  }
})

it('publishes only rows with current folder authority and current lifecycle evidence', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  let includeAbsent = true
  const getAllWorktreeMetaForHost = (): Record<string, WorktreeMeta> => ({
    [retainedWorkspace]: localMeta,
    ...(includeAbsent ? { [absentWorkspace]: localMeta } : {})
  })
  const store = {
    getRepos: () => [repo],
    getFolderWorkspaces: () => [],
    getProjectGroups: () => [],
    getAllWorktreeMeta: getAllWorktreeMetaForHost,
    getAllWorktreeMetaForHost,
    getRepo: (id: string) => (id === repo.id ? repo : undefined),
    getWorktreeMeta: () => undefined
  }
  const bindings = new Map<string, string>()
  daemon.listSessions.mockRejectedValueOnce(new Error('no boot fixture inventory'))
  await hydrateLocalPtyRegistryAtBoot(store, (id, workspace) => bindings.set(id, workspace))

  let finish!: (rows: SessionInfo[]) => void
  const sessions = new Promise<SessionInfo[]>((resolve) => {
    finish = resolve
  })
  const tracker = new DaemonPtyInventoryObservation(new Set(), new Map())
  daemon.observeConnectedSessions.mockImplementationOnce(() => {
    const observation = tracker.beginReadObservation()
    return {
      sessions,
      isActive: () => tracker.isActiveObservation(observation),
      isCurrent: (info: SessionInfo) =>
        tracker.isCurrentObservation(observation, info.sessionId, info.incarnationId),
      dispose: () => tracker.end(observation)
    }
  })
  expect(recoverIncompleteLocalPtyRegistry()).toBe(true)

  includeAbsent = false
  tracker.retire(retired, 'fixture-incarnation')
  finish([row(retained), row(absent), row(retired, 'fixture-incarnation')])
  await vi.advanceTimersByTimeAsync(0)

  expect(bindings).toEqual(new Map([[retained, retainedWorkspace]]))
  expect(listRegisteredPtys().map(({ ptyId }) => ptyId)).toEqual([retained])
})
