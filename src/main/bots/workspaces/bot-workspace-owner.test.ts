import { botHomeLookup } from '../../runtime/workspaces/process-listing/runtime-worktree-ps-summaries'
import { describe, expect, it, vi } from 'vitest'
import { botOwnerOf, readHostBotWorkspacePlace } from './bot-workspace-place'
import { updateRuntimeManagedWorktreeMetadata } from '../../runtime/workspaces/metadata/runtime-managed-worktree-metadata'
import { makeTestBot } from '../core/bot.test-fixture'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { WorkspaceBotOwner } from '#shared/worktree/types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { WorkspaceLineage, WorktreeLineage } from '#shared/worktree/lineage-types'
import type { WorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { ResolvedWorktree } from '../../runtime/workspaces/catalog/runtime-worktree-path-identity'
import type { Bot } from '#shared/bot-types'

const INST_ALPHA = 'inst-alpha'
const BOT_NOVA_ID = 'bot-nova'
const BOT_ORION_ID = 'bot-orion'
const HOME_NOVA = 'folder-home-nova'
const HOME_ORION = 'folder-home-orion'
const HOME_GROUP = 'folder-home-group'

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
    makeTestBot({ id: BOT_NOVA_ID, name: 'Nova', folderWorkspaceId: HOME_NOVA }),
    makeTestBot({ id: BOT_ORION_ID, name: 'Orion', folderWorkspaceId: HOME_ORION })
  ]
  const folders = new Map<string, FolderWorkspace>(
    (init?.folders ?? [makeFolder(HOME_NOVA), makeFolder(HOME_ORION), makeFolder(HOME_GROUP)]).map(
      (f) => [f.id, f]
    )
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
    getWorktreeMetaForHost: (id: string) => metas[id],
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
    getCrossStoreWorkspaceLineage: () => undefined,
    setFolderParentLineage: (_target: unknown, row: WorkspaceLineage) => {
      workspaceLineage[row.childWorkspaceKey] = row
      return row
    },
    getActiveWslProjectMove: () => null,
    getRetiredWorktreeNames: () => [],
    addRetiredWorktreeName: () => {}
  })
  return { store, metas, folders, worktreeLineage, workspaceLineage }
}

describe('durable workspace botOwner', () => {
  it('reads projected lineage once per listing and sees a changed projection next time', () => {
    const { store, workspaceLineage } = makeInMemoryStore()
    const rows = ['one', 'two'].map((id) => makeWorktreeRow(id))
    const trees = vi.spyOn(store, 'getAllWorktreeLineage')
    const single = vi.spyOn(store, 'getWorktreeLineage')
    const workspace = vi.spyOn(store, 'getWorkspaceLineage')
    const bulk = vi
      .spyOn(store, 'getAllWorkspaceLineage')
      .mockImplementation(() => ({ ...workspaceLineage }))
    const list = () => {
      const home = botHomeLookup(store, rows, INST_ALPHA)
      return rows.map((row) => home(`worktree:${row.id}`, row))
    }
    workspaceLineage['worktree:one'] = {
      childWorkspaceKey: 'worktree:one',
      parentWorkspaceKey: `folder:${HOME_NOVA}`,
      origin: 'manual',
      capture: { source: 'manual-action', confidence: 'explicit' },
      createdAt: 1
    }
    expect(list()).toEqual([`folder:${HOME_NOVA}`, undefined])
    delete workspaceLineage['worktree:one']
    expect(list()).toEqual([undefined, undefined])
    expect(single).not.toHaveBeenCalled()
    expect(workspace).not.toHaveBeenCalled()
    expect(bulk).toHaveBeenCalledTimes(2)
    expect(trees).toHaveBeenCalledTimes(2)
  })

  it('survives manual re-parent, clears on Move to Project (noParent), and refuses local botOwner spoofing', async () => {
    const workerId = 'repo-demo::/work/wt-stamped'
    const otherHumanId = 'repo-demo::/work/wt-other-human'
    const stamp: WorkspaceBotOwner = {
      installationId: INST_ALPHA,
      botId: BOT_NOVA_ID,
      how: 'created'
    }
    const { store, metas } = makeInMemoryStore({
      metas: {
        [workerId]: makeMeta(workerId, { botOwner: stamp }),
        [otherHumanId]: makeMeta(otherHumanId)
      }
    })
    const workerRow = makeWorktreeRow(workerId, { botOwner: stamp })
    const otherRow = makeWorktreeRow(otherHumanId)

    await updateRuntimeManagedWorktreeMetadata({
      selector: `id:${workerId}`,
      updates: {
        botOwner: { installationId: INST_ALPHA, botId: BOT_ORION_ID, how: 'created' },
        lineage: { parentWorktree: `id:${otherHumanId}` }
      },
      store,
      ports: {
        resolveWorktree: async () => workerRow,
        resolveParent: async () => ({
          type: 'worktree',
          workspaceKey: `worktree:${otherHumanId}`,
          worktree: otherRow,
          instanceId: otherRow.instanceId!
        }),
        validateParent: () => {},
        invalidateResolved: () => {},
        invalidateScan: () => {},
        notifyChanged: () => {},
        showWorktree: async () => workerRow
      }
    })
    expect(metas[workerId]?.botOwner).toEqual(stamp)

    // Explicit Move to Project (noParent: true) transfers ownership back to the project (#60555 / #60704).
    await updateRuntimeManagedWorktreeMetadata({
      selector: `id:${workerId}`,
      updates: { lineage: { noParent: true } },
      store,
      ports: {
        resolveWorktree: async () => workerRow,
        resolveParent: async () => {
          throw new Error('unused')
        },
        validateParent: () => {},
        invalidateResolved: () => {},
        invalidateScan: () => {},
        notifyChanged: () => {},
        showWorktree: async () => workerRow
      }
    })
    expect(metas[workerId]?.botOwner).toBeUndefined()
    expect(
      botOwnerOf(store, { workspaceId: workerId }, { ownInstallationId: INST_ALPHA })
    ).toBeNull()
    expect(readHostBotWorkspacePlace(store, workerId)).toBeNull()
  })

  it('changes hands under a bot home only when the move asks for it', async () => {
    const createdId = 'repo-demo::/work/wt-created'
    const unownedId = 'repo-demo::/work/wt-unowned'
    const created: WorkspaceBotOwner = {
      installationId: INST_ALPHA,
      botId: BOT_NOVA_ID,
      how: 'created',
      originChatSessionId: 'chat-nova'
    }
    const { store, metas } = makeInMemoryStore({
      metas: {
        [createdId]: makeMeta(createdId, { botOwner: created }),
        [unownedId]: makeMeta(unownedId)
      }
    })
    const move = async (workerId: string, folderId: string, takeBotOwnership?: true) => {
      const workerRow = makeWorktreeRow(workerId)
      await updateRuntimeManagedWorktreeMetadata({
        selector: `id:${workerId}`,
        updates: { lineage: { parentWorktree: `folder:${folderId}`, takeBotOwnership } },
        store,
        ports: {
          resolveWorktree: async () => workerRow,
          resolveParent: async () => ({
            type: 'folder',
            workspaceKey: `folder:${folderId}`,
            folderWorkspace: makeFolder(folderId),
            instanceId: folderId
          }),
          validateParent: () => {},
          readStoreInstallationId: async () => INST_ALPHA,
          invalidateResolved: () => {},
          invalidateScan: () => {},
          notifyChanged: () => {},
          showWorktree: async () => workerRow
        }
      })
      return metas[workerId]?.botOwner
    }

    // A sidebar drag or Hand to bot's own move, and its way back out.
    expect(await move(unownedId, HOME_ORION)).toBeUndefined()
    expect(await move(unownedId, HOME_GROUP)).toBeUndefined()
    expect(await move(createdId, HOME_ORION)).toEqual(created)
    expect(await move(createdId, HOME_GROUP)).toEqual(created)

    expect(await move(createdId, HOME_NOVA, true)).toEqual(created)
    // `worktree set --parent-worktree current` from Orion's Home Chat (#82063).
    expect(await move(createdId, HOME_ORION, true)).toEqual({
      installationId: INST_ALPHA,
      botId: BOT_ORION_ID,
      how: 'handed-over'
    })
    expect(
      botOwnerOf(store, { workspaceId: createdId }, { ownInstallationId: INST_ALPHA })
    ).toMatchObject({ kind: 'bot', botId: BOT_ORION_ID })
  })
})
