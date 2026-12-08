import { describe, expect, it } from 'vitest'
import { botOwnerOf, readHostBotWorkspacePlace } from '../../../bots/bot-workspace-place'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { WorkspaceBotOwner } from '../../../../shared/worktree/types'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import { updateRuntimeManagedWorktreeMetadata } from './runtime-managed-worktree-metadata'

const INST = 'inst-alpha'
const BOT = 'bot-nova'
const HANDED_ID = 'repo-demo::/work/wt-handed'
const CREATED_ID = 'repo-demo::/work/wt-created'

function meta(id: string, botOwner: WorkspaceBotOwner): WorktreeMeta {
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
    hostId: 'local',
    botOwner
  }
}

function row(id: string, botOwner: WorkspaceBotOwner): ResolvedWorktree {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: noParent reads only id, repoId, and hostId.
  return { id, repoId: 'repo-demo', hostId: 'local', botOwner } as ResolvedWorktree
}

function storeFor(metas: Record<string, WorktreeMeta>) {
  const lineage = new Set<string>([worktreeWorkspaceKey(HANDED_ID)])
  const store = {
    getRepos: () => [],
    getSettings: () => ({ botsEnabled: true }),
    getBots: () => [makeTestBot({ id: BOT, name: 'Nova', folderWorkspaceId: 'folder-home-nova' })],
    getWorktreeMeta: (id: string) => metas[id],
    peekWorktreeMetaForHost: (id: string) => metas[id],
    getWorktreeLineage: () => undefined,
    removeWorktreeLineage: (target: { id: string }) => {
      lineage.delete(worktreeWorkspaceKey(target.id))
    },
    setWorktreeMeta: (target: { id: string }, patch: Partial<WorktreeMeta>) => {
      metas[target.id] = mergeWorktreeMetaForWrite(metas[target.id], patch)
      return metas[target.id]
    },
    getActiveWslProjectMove: () => null
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: noParent touches only the members above.
    store: store as unknown as RuntimeStore,
    released: (id: string) => !lineage.has(worktreeWorkspaceKey(id))
  }
}

async function moveToProject(
  store: RuntimeStore,
  id: string,
  botOwner: WorkspaceBotOwner
): Promise<void> {
  await updateRuntimeManagedWorktreeMetadata({
    selector: `id:${id}`,
    updates: { lineage: { noParent: true } },
    store,
    ports: {
      resolveWorktree: async () => row(id, botOwner),
      resolveParent: async () => {
        throw new Error('unused')
      },
      validateParent: () => {},
      invalidateResolved: () => {},
      invalidateScan: () => {},
      notifyChanged: () => {},
      showWorktree: async () => row(id, botOwner)
    }
  })
}

describe('Move to Project on a handed-over workspace', () => {
  it('clears the handed-over stamp and leaves a bot-created stamp', async () => {
    const handed: WorkspaceBotOwner = { installationId: INST, botId: BOT, how: 'handed-over' }
    const created: WorkspaceBotOwner = { installationId: INST, botId: BOT, how: 'created' }
    const metas = {
      [HANDED_ID]: meta(HANDED_ID, handed),
      [CREATED_ID]: meta(CREATED_ID, created)
    }
    const { store, released } = storeFor(metas)

    await moveToProject(store, HANDED_ID, handed)
    expect(metas[HANDED_ID]?.botOwner).toBeUndefined()
    expect(released(HANDED_ID)).toBe(true)
    expect(botOwnerOf(store, { workspaceId: HANDED_ID }, { ownInstallationId: INST })).toBeNull()
    expect(readHostBotWorkspacePlace(store, HANDED_ID)).toBeNull()

    await moveToProject(store, CREATED_ID, created)
    expect(metas[CREATED_ID]?.botOwner).toEqual(created)
    expect(botOwnerOf(store, { workspaceId: CREATED_ID }, { ownInstallationId: INST })).toEqual({
      kind: 'bot',
      ...created
    })
  })
})
