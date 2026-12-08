import { describe, expect, it } from 'vitest'
import { botOwnerOf } from './bot-workspace-place'
import { updateRuntimeManagedWorktreeMetadata } from '../runtime/workspaces/metadata/runtime-managed-worktree-metadata'
import type { ResolvedWorkspaceParent } from '../runtime/workspaces/lineage/runtime-worktree-lineage-resolution'
import { makeTestBot } from './bot.test-fixture'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { WorkspaceBotOwner } from '../../shared/worktree/types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { WorkspaceLineage, WorktreeLineage } from '../../shared/worktree/lineage-types'
import type { WorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { ResolvedWorktree } from '../runtime/workspaces/catalog/runtime-worktree-path-identity'
import type { Bot } from '../../shared/bot-types'

const INST_ALPHA = 'inst-alpha'
const BOT_NOVA_ID = 'bot-nova'
const HOME_NOVA = 'folder-home-nova'

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the members exercised by the unit under test.
  return value as T
}

function makeMeta(id: string, overrides: Partial<WorktreeMeta> = {}): WorktreeMeta {
  return {
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    instanceId: `${id}#1`,
    ...overrides
  }
}

function makeWorktreeRow(id: string, overrides: Partial<ResolvedWorktree> = {}): ResolvedWorktree {
  const [repoId = 'repo-demo', path = `/work/${id}`] = id.includes('::')
    ? id.split('::')
    : ['repo-demo', `/work/${id}`]
  return {
    id,
    repoId,
    path,
    head: 'abc123',
    branch: 'main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 10,
    hostId: 'local',
    instanceId: `${id}#1`,
    lineage: null,
    parentWorktreeId: null,
    childWorktreeIds: [],
    git: { path, head: 'abc123', branch: 'main', isBare: false, isMainWorktree: false },
    ...overrides
  }
}

function makeFolder(id: string, botOwner?: WorkspaceBotOwner): FolderWorkspace {
  return {
    id,
    projectGroupId: 'pg-demo',
    name: id,
    folderPath: `/folders/${id}`,
    connectionId: null,
    executionHostId: 'local',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 10,
    createdAt: 1,
    updatedAt: 1,
    ...(botOwner ? { botOwner } : {})
  }
}

function makeInMemoryStore(init?: {
  bots?: Bot[]
  folders?: FolderWorkspace[]
  metas?: Record<string, WorktreeMeta>
  worktreeLineage?: Record<string, WorktreeLineage>
  workspaceLineage?: Record<WorkspaceKey, WorkspaceLineage>
  workspaceDir?: string
}) {
  const bots = init?.bots ?? [
    makeTestBot({ id: BOT_NOVA_ID, name: 'Nova', folderWorkspaceId: HOME_NOVA })
  ]
  const folders = new Map<string, FolderWorkspace>(
    (init?.folders ?? [makeFolder(HOME_NOVA)]).map((f) => [f.id, f])
  )
  const metas: Record<string, WorktreeMeta> = { ...init?.metas }
  const worktreeLineage: Record<string, WorktreeLineage> = { ...init?.worktreeLineage }
  const workspaceLineage: Record<WorkspaceKey, WorkspaceLineage> = { ...init?.workspaceLineage }
  const store = stub<RuntimeStore>({
    getSettings: () => ({
      botsEnabled: true,
      workspaceDir: init?.workspaceDir ?? '/tmp/orca-test-ws',
      nestWorkspaces: false,
      disabledTuiAgents: []
    }),
    getRepos: () => [{ id: 'repo-demo', displayName: 'Demo', path: '/repos/demo' }],
    getProjectGroups: () => [{ id: 'pg-demo', name: 'Demo Group' }],
    getProjectHostSetups: () => [],
    getBots: () => bots,
    getFolderWorkspace: (id: string) => folders.get(id),
    getFolderWorkspaces: () => [...folders.values()],
    updateFolderWorkspace: (id: string, patch: Partial<FolderWorkspace>) => {
      const existing = folders.get(id)
      if (!existing) {
        return null
      }
      const next = { ...existing, ...patch }
      folders.set(id, next)
      return next
    },
    getWorktreeMeta: (id: string) => metas[id],
    getAllWorktreeMeta: () => metas,
    peekWorktreeMetaForHost: (id: string) => metas[id],
    setWorktreeMeta: (target: string | { id: string }, patch: Partial<WorktreeMeta>) => {
      const id = typeof target === 'string' ? target : target.id
      metas[id] = { ...(metas[id] ?? makeMeta(id)), ...patch }
      return metas[id]
    },
    getWorktreeLineage: (id: string) => worktreeLineage[id],
    getAllWorktreeLineage: () => worktreeLineage,
    setWorktreeLineage: (_target: unknown, record: WorktreeLineage) => {
      worktreeLineage[record.worktreeId] = record
      workspaceLineage[`worktree:${record.worktreeId}`] = {
        childWorkspaceKey: `worktree:${record.worktreeId}`,
        childInstanceId: record.worktreeInstanceId,
        parentWorkspaceKey: `worktree:${record.parentWorktreeId}`,
        parentInstanceId: record.parentWorktreeInstanceId,
        origin: record.origin,
        capture: record.capture,
        createdAt: record.createdAt
      }
      return record
    },
    removeWorktreeLineage: (target: string | { id: string }) => {
      const id = typeof target === 'string' ? target : target.id
      delete worktreeLineage[id]
      delete workspaceLineage[`worktree:${id}`]
    },
    getWorkspaceLineage: (key: WorkspaceKey) => workspaceLineage[key],
    getAllWorkspaceLineage: () => workspaceLineage,
    setFolderParentLineage: (_target: unknown, row: WorkspaceLineage) => {
      workspaceLineage[row.childWorkspaceKey] = row
      return row
    },
    getAllCrossStoreWorkspaceLineage: () => ({}),
    getActiveWslProjectMove: () => null,
    getRetiredWorktreeNames: () => [],
    addRetiredWorktreeName: () => {}
  })
  return { store, metas, folders, worktreeLineage, workspaceLineage }
}

describe('releasing a bot-owned worktree', () => {
  it('drops a parent link that still resolves to a bot home', async () => {
    const workerId = 'repo-demo::/work/wt-stamped'
    const stamp: WorkspaceBotOwner = {
      installationId: INST_ALPHA,
      botId: BOT_NOVA_ID,
      how: 'created'
    }
    const { store, metas } = makeInMemoryStore({
      metas: { [workerId]: makeMeta(workerId, { botOwner: stamp }) }
    })
    const workerRow = makeWorktreeRow(workerId, { botOwner: stamp })
    await updateRuntimeManagedWorktreeMetadata({
      selector: `id:${workerId}`,
      updates: {
        clearBotOwner: true,
        lineage: { parentWorktree: `folder:${HOME_NOVA}`, matchFolderWorkspaces: true }
      },
      store,
      ports: {
        resolveWorktree: async () => workerRow,
        resolveParent: async (): Promise<ResolvedWorkspaceParent> => ({
          type: 'folder',
          workspaceKey: `folder:${HOME_NOVA}`,
          folderWorkspace: store.getFolderWorkspace!(HOME_NOVA)!,
          instanceId: HOME_NOVA
        }),
        validateParent: () => {},
        invalidateResolved: () => {},
        invalidateScan: () => {},
        notifyChanged: () => {},
        showWorktree: async () => workerRow
      }
    })
    expect(metas[workerId]?.botOwner).toBeUndefined()
    expect(store.getWorkspaceLineage!(`worktree:${workerId}`)).toBeUndefined()
    expect(
      botOwnerOf(store, { workspaceId: workerId }, { ownInstallationId: INST_ALPHA })
    ).toBeNull()
  })
})
