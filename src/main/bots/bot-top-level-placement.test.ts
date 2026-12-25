import { describe, expect, it, vi } from 'vitest'
import { BotWorktreeLineageController } from '../runtime/workspaces/lineage/runtime-bot-worktree-lineage-controller'
import { WorktreeCreate } from '../../shared/rpc-contract/workspaces/worktree-create-params'
import { buildManagedWorktreeCreateArgs } from '../runtime/rpc/methods/workspaces/worktree-create-args'
import { resolveWorkerWorktreeCreationTarget } from '../runtime/rpc/methods/orchestration/worker/start/placement/worker-worktree-creation'
import { buildRuntimeWorktreePsSummaries } from '../runtime/workspaces/process-listing/runtime-worktree-ps-summaries'
import {
  collectAgentWorkerWorkspaces,
  collectAgentWorkspaceSet
} from '../runtime/workspaces/process-listing/agent-workspace-set'
import { recordCreatedWorktreeLineage } from '../runtime/workspaces/lineage/runtime-worktree-lineage-recording'
import { OrcaRuntimeWithListManagedWorktrees } from '../runtime/workspaces/managed-workspace-operations'
import { WORKTREE_SHOW_METHOD } from '../runtime/rpc/methods/workspaces/worktree-show-method'
import { updateRuntimeManagedWorktreeMetadata } from '../runtime/workspaces/metadata/runtime-managed-worktree-metadata'
import { readHostBotWorkspacePlace } from './bot-workspace-place'
import {
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import type { WorkspaceLineage } from '../../shared/worktree/lineage-types'
import {
  getBotHiddenWorktreeIdentities,
  getBotWorkerWorktrees
} from '../../shared/bots/workspaces/bot-homes'
import {
  buildBotWorkerOwners,
  resolveSidebarRevealTarget
} from '../../shared/sidebar-list/sidebar-reveal-target'
import { getWorktreeHostIdentity } from '../../shared/worktree/host-qualified-identity'
import { getFolderWorkspaceHostIdentity } from '../../shared/folder-workspaces/folder-workspace-worktree'
import { normalizeFolderWorkspaces } from '../../shared/folder-workspaces/folder-workspaces'
import { makeTestBot } from './bot.test-fixture'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { Worktree } from '../../shared/worktree/types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { ResolvedWorktree } from '../runtime/workspaces/catalog/runtime-worktree-path-identity'

const INST_ALPHA = 'inst-alpha'
const AGENT_NOVA_ID = 'agent-nova'
const HOME_NOVA = 'folder-home-nova'

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the members exercised by the unit under test.
  return value as T
}

function makeFolder(id: string): FolderWorkspace {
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
    updatedAt: 1
  }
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
  const [repoId = 'repo-demo', path = `/work/${id}`] = id.split('::')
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

describe('explicit top-level placement from an agent home', () => {
  it('places --no-parent and new-top-level under the project while keeping new-child under the agent', async () => {
    const folder = makeFolder(HOME_NOVA)
    const metas: Record<string, WorktreeMeta> = {}
    const workspaceLineage: Record<WorkspaceKey, WorkspaceLineage> = {}
    const store = stub<RuntimeStore>({
      getSettings: () => ({ botsEnabled: true }),
      getRepos: () => [{ id: 'repo-demo', displayName: 'Demo', path: '/repos/demo' }],
      getProjectGroups: () => [],
      getBots: () => [
        makeTestBot({ id: AGENT_NOVA_ID, name: 'Nova', folderWorkspaceId: HOME_NOVA })
      ],
      getFolderWorkspace: (id: string) => (id === HOME_NOVA ? folder : undefined),
      getFolderWorkspaces: () => [folder],
      getWorktreeMeta: (id: string) => metas[id],
      getAllWorktreeMeta: () => metas,
      peekWorktreeMetaForHost: (id: string) => metas[id],
      getWorktreeLineage: () => undefined,
      getAllWorktreeLineage: () => ({}),
      getWorkspaceLineage: (key: WorkspaceKey) => workspaceLineage[key],
      getAllWorkspaceLineage: () => workspaceLineage,
      setFolderParentLineage: (_target: unknown, row: WorkspaceLineage) => {
        workspaceLineage[row.childWorkspaceKey] = row
        return row
      },
      removeWorktreeLineage: (target: string | { id: string }) => {
        const id = typeof target === 'string' ? target : target.id
        delete workspaceLineage[worktreeWorkspaceKey(id)]
      },
      setWorktreeMeta: (target: string | { id: string }, patch: Partial<WorktreeMeta>) => {
        const id = typeof target === 'string' ? target : target.id
        metas[id] = { ...(metas[id] ?? makeMeta(id)), ...patch }
        return metas[id]
      },
      getAllCrossStoreWorkspaceLineage: () => ({})
    })
    const controller = new BotWorktreeLineageController({
      getStore: () => store,
      getDb: () => null,
      resolveWorkspace: async () => ({ kind: 'folder', folder, hostId: 'local' }),
      showTerminal: async () => ({ worktreeId: `folder:${HOME_NOVA}` }),
      getSessionWorkspaceKey: async (id) => {
        if (id === 'sess-nova-home') {
          return `folder:${HOME_NOVA}`
        }
        throw new Error('unknown_session')
      }
    })
    vi.spyOn(controller, 'readStoreInstallationId').mockResolvedValue(INST_ALPHA)
    const dispatch = { taskId: 'task-1', orchestrationRunId: 'run-1' }

    // worktree create --no-parent from Home Chat stays top-level and keeps the durable owner stamp.
    const cliCreateArgs = buildManagedWorktreeCreateArgs(
      WorktreeCreate.parse({
        repo: 'repo-demo',
        noParent: true,
        callerAgentSessionId: 'sess-nova-home'
      }),
      {}
    )
    const cliNoParentRes = await controller.resolveCreate(cliCreateArgs.lineage)
    expect(cliNoParentRes).toEqual({
      kind: 'none',
      warnings: [],
      botOwner: {
        installationId: INST_ALPHA,
        botId: AGENT_NOVA_ID,
        how: 'created',
        placement: 'top-level'
      }
    })

    // worker-start --worktree new-top-level from Home Chat does the same.
    const topTarget = await resolveWorkerWorktreeCreationTarget({
      runtime: stub({ showManagedWorktree: vi.fn() }),
      requestedWorktree: 'new-top-level',
      repo: 'repo-demo',
      callerWorktreeId: `folder:${HOME_NOVA}`
    })
    expect(topTarget).toEqual({ repoSelector: 'repo-demo' })
    const topWorkerRes = await controller.resolveCreate({
      noParent: true,
      callerTerminalHandle: 'orca_session_id:sess-nova-home',
      callerAgentSessionId: 'sess-nova-home',
      orchestrationContext: dispatch
    })
    expect(topWorkerRes).toEqual({
      kind: 'none',
      warnings: [],
      orchestrationProvenance: dispatch,
      botOwner: {
        installationId: INST_ALPHA,
        botId: AGENT_NOVA_ID,
        how: 'created',
        placement: 'top-level'
      }
    })

    // worker-start --worktree new-child from Home Chat stays under the agent and keeps dispatch lineage.
    const childTarget = await resolveWorkerWorktreeCreationTarget({
      runtime: stub({ showManagedWorktree: vi.fn() }),
      requestedWorktree: 'new-child',
      repo: 'repo-demo',
      callerWorktreeId: `folder:${HOME_NOVA}`
    })
    expect(childTarget).toEqual({
      repoSelector: 'repo-demo',
      parentFolderWorkspace: `folder:${HOME_NOVA}`
    })
    const childWorkerRes = await controller.resolveCreate({
      parentWorkspace: childTarget.parentFolderWorkspace,
      noParent: false,
      callerTerminalHandle: 'orca_session_id:sess-nova-home',
      callerAgentSessionId: 'sess-nova-home',
      orchestrationContext: dispatch
    })
    expect(childWorkerRes).toMatchObject({
      kind: 'lineage',
      parent: { workspaceKey: `folder:${HOME_NOVA}` },
      ...dispatch,
      botOwner: { installationId: INST_ALPHA, botId: AGENT_NOVA_ID, how: 'created' }
    })
    expect(childWorkerRes.botOwner?.placement).toBeUndefined()

    // Sidebar lists explicit top-level creates under Projects, while ps attribution & sharing still see Nova.
    const topId = 'repo-demo::/work/wt-home-no-parent'
    const childId = 'repo-demo::/work/wt-home-child'
    metas[topId] = makeMeta(topId, {
      botOwner: cliNoParentRes.botOwner,
      orchestrationProvenance: topWorkerRes.orchestrationProvenance
    })
    metas[childId] = makeMeta(childId, { botOwner: childWorkerRes.botOwner })
    const topRow = makeWorktreeRow(topId, {
      botOwner: cliNoParentRes.botOwner,
      orchestrationProvenance: topWorkerRes.orchestrationProvenance
    })
    const childRow = makeWorktreeRow(childId, { botOwner: childWorkerRes.botOwner })
    const childrenByParent = new Map<string, readonly Worktree[]>([
      [getFolderWorkspaceHostIdentity(folder), [childRow]]
    ])
    const novaOwner = {
      botId: AGENT_NOVA_ID,
      hostId: 'local' as const,
      installationId: INST_ALPHA
    }
    const hidden = getBotHiddenWorktreeIdentities([folder], childrenByParent, {
      rows: [topRow, childRow],
      owners: [novaOwner]
    })
    expect(hidden.has(getWorktreeHostIdentity(topRow))).toBe(true)
    expect(hidden.has(getWorktreeHostIdentity(childRow))).toBe(true)

    const agentTree = getBotWorkerWorktrees(folder, childrenByParent, {
      rows: [topRow, childRow],
      owner: novaOwner
    })
    expect(agentTree.childWorktrees.map((w) => w.id)).toEqual([childId, topId])

    const revealOwner = {
      kind: 'bot' as const,
      entryKey: `local/${AGENT_NOVA_ID}`,
      home: folder,
      botId: AGENT_NOVA_ID,
      hostId: 'local' as const,
      installationId: INST_ALPHA,
      hidden: false,
      hostDown: false
    }
    const workerOwners = buildBotWorkerOwners([revealOwner], childrenByParent, [topRow, childRow])
    expect(
      resolveSidebarRevealTarget({
        botsEnabled: true,
        hideBotCreatedWorkspaces: true,
        owners: [revealOwner],
        workerOwners,
        activeView: 'terminal',
        activeWorkspaceId: topId,
        activeHostId: 'local',
        frontTab: null,
        activeIsArchived: false
      })
    ).toMatchObject({
      section: 'bots',
      entryKey: `local/${AGENT_NOVA_ID}`,
      worker: { id: topId, hostId: 'local', ancestors: [] }
    })
    expect(
      resolveSidebarRevealTarget({
        botsEnabled: true,
        hideBotCreatedWorkspaces: false,
        owners: [revealOwner],
        workerOwners,
        activeView: 'terminal',
        activeWorkspaceId: topId,
        activeHostId: 'local',
        frontTab: null,
        activeIsArchived: false
      })
    ).toEqual({ section: 'projects', worktreeId: topId, executionHostId: 'local' })

    const summaries = buildRuntimeWorktreePsSummaries({
      store,
      resolvedWorktrees: [topRow, childRow],
      platformByRepoId: new Map([['repo-demo', 'darwin']])
    })
    expect([...summaries.values()].find((s) => s.worktreeId === topId)?.bot).toBe('Nova')
    expect(
      collectAgentWorkspaceSet(store, [topRow, childRow], AGENT_NOVA_ID, INST_ALPHA)?.keys.has(
        `worktree:${topId}`
      )
    ).toBe(true)
    // Notifications: explicit top-level notifies like a normal project workspace; new-child stays muted.
    expect(readHostBotWorkspacePlace(store, topId)).toBeNull()
    expect(readHostBotWorkspacePlace(store, childId)).toBe('below-home')

    // No parentless lineage row is ever stored or sent on the wire to older clients;
    // task provenance lives on the row, is surfaced by worktree show, and is read by worker collection.
    const recordedTop = recordCreatedWorktreeLineage(store, topRow, topWorkerRes)
    expect(recordedTop.lineage).toBeNull()
    expect(recordedTop.workspaceLineage).toBeNull()
    const recordedChild = recordCreatedWorktreeLineage(store, childRow, childWorkerRes)
    expect(recordedChild.workspaceLineage?.parentWorkspaceKey).toBe(`folder:${HOME_NOVA}`)

    const wireLineage = await controller.listWorkspaceLineage()
    const topKey = worktreeWorkspaceKey(topId)
    expect(wireLineage[topKey]).toBeUndefined()
    for (const record of Object.values(wireLineage)) {
      expect(typeof record.parentWorkspaceKey).toBe('string')
      expect(record.parentWorkspaceKey.length).toBeGreaterThan(0)
    }

    const showRaw = (row: ResolvedWorktree) =>
      OrcaRuntimeWithListManagedWorktrees.prototype.showManagedWorktree.call(
        stub({ store, resolveWorkspaceSelector: async () => row }),
        `id:${row.id}`
      )
    const callWorktreeShow = (row: ResolvedWorktree) =>
      WORKTREE_SHOW_METHOD.handler(
        { worktree: `id:${row.id}` },
        stub({
          runtime: {
            showManagedWorktree: async () => showRaw(row),
            readBotWorkspacePlace: (id: string) => readHostBotWorkspacePlace(store, id)
          }
        })
      )

    // showManagedWorktree (used by worktree.set and internal callers) never synthesizes a parentless lineage record.
    expect((await showRaw(topRow)).workspaceLineage).toBeNull()

    // worktree.show / worktree current projects orchestrationProvenance into workspaceLineage when no parent exists.
    const shownTop = (await callWorktreeShow(topRow)).worktree
    expect(shownTop.workspaceLineage).toMatchObject({ childWorkspaceKey: topKey, ...dispatch })
    expect('parentWorkspaceKey' in (shownTop.workspaceLineage ?? {})).toBe(false)

    // Folder workspace rows already carry `folder:<id>` as their id; worktree.show preserves it as childWorkspaceKey.
    const folderTopRow = makeWorktreeRow('folder:folder-top-level', {
      orchestrationProvenance: dispatch
    })
    const shownFolderTop = (await callWorktreeShow(folderTopRow)).worktree
    expect(shownFolderTop.workspaceLineage).toMatchObject({
      childWorkspaceKey: 'folder:folder-top-level',
      ...dispatch
    })
    expect('parentWorkspaceKey' in (shownFolderTop.workspaceLineage ?? {})).toBe(false)

    // worktree.show never mixes a synthesized same-store workspaceLineage with a crossStoreLineage parent.
    const crossStoreTopRow = makeWorktreeRow(topId, { orchestrationProvenance: dispatch })
    const shownWithCrossParent = await WORKTREE_SHOW_METHOD.handler(
      { worktree: `id:${topId}` },
      stub({
        runtime: {
          showManagedWorktree: async () => ({
            ...(await showRaw(crossStoreTopRow)),
            crossStoreLineage: {
              childWorkspaceKey: topKey,
              childInstanceId: crossStoreTopRow.instanceId ?? null,
              parent: {
                installationId: 'inst-other',
                workspaceKey: worktreeWorkspaceKey('repo-demo::/work/remote-parent'),
                instanceId: 'remote-parent#1'
              },
              inferredFrom: 'orchestration-context',
              createdAt: 1
            }
          }),
          readBotWorkspacePlace: () => null
        }
      })
    )
    expect(shownWithCrossParent.worktree.workspaceLineage).toBeNull()

    // worktree.set removing an orchestrated workspace's parent returns no parentless lineage record,
    // while task provenance survives on the row for worktree.show.
    const childWithProv = makeWorktreeRow(childId, {
      botOwner: childWorkerRes.botOwner,
      orchestrationProvenance: dispatch
    })
    metas[childId] = makeMeta(childId, {
      botOwner: childWorkerRes.botOwner,
      orchestrationProvenance: dispatch
    })
    const setAfterUnnest = await updateRuntimeManagedWorktreeMetadata({
      store,
      selector: `id:${childId}`,
      updates: { lineage: { noParent: true } },
      ports: {
        resolveWorktree: async () => childWithProv,
        resolveParent: async () => {
          throw new Error('unused')
        },
        validateParent: () => {},
        showWorktree: async () => showRaw({ ...childWithProv, botOwner: metas[childId]?.botOwner }),
        invalidateResolved: () => {},
        invalidateScan: () => {},
        notifyChanged: () => {}
      }
    })
    expect(setAfterUnnest).toMatchObject({ workspaceLineage: null })
    expect(metas[childId]?.botOwner).toBeUndefined()
    expect(metas[childId]?.orchestrationProvenance).toEqual(dispatch)

    const shownReleased = (
      await callWorktreeShow({ ...childWithProv, botOwner: metas[childId]?.botOwner })
    ).worktree
    expect(shownReleased.workspaceLineage).toMatchObject(dispatch)
    expect('parentWorkspaceKey' in (shownReleased.workspaceLineage ?? {})).toBe(false)

    expect(
      collectAgentWorkerWorkspaces(store, [topRow], [AGENT_NOVA_ID]).get(AGENT_NOVA_ID)
    ).toEqual([{ key: topKey, taskId: dispatch.taskId }])

    // Normal (non-agent) coordinator using new-top-level also records orchestrationProvenance without a parentless lineage row.
    const humanController = new BotWorktreeLineageController({
      getStore: () => store,
      getDb: () => null,
      resolveWorkspace: async () => ({
        kind: 'worktree',
        worktree: makeWorktreeRow('repo-demo::/work/wt-human')
      }),
      showTerminal: async () => ({ worktreeId: 'repo-demo::/work/wt-human' }),
      getSessionWorkspaceKey: async () => 'repo-demo::/work/wt-human'
    })
    const humanTopRes = await humanController.resolveCreate({
      noParent: true,
      callerTerminalHandle: 'term-human',
      orchestrationContext: { taskId: 'task-human', orchestrationRunId: 'run-human' }
    })
    expect(humanTopRes).toEqual({
      kind: 'none',
      warnings: [],
      orchestrationProvenance: { taskId: 'task-human', orchestrationRunId: 'run-human' }
    })
    expect(humanTopRes.botOwner).toBeUndefined()
    expect(
      recordCreatedWorktreeLineage(
        store,
        makeWorktreeRow('repo-demo::/work/wt-human-top'),
        humanTopRes
      ).workspaceLineage
    ).toBeNull()

    // Children created under an explicit top-level workspace inherit top-level placement so they stay nested under it.
    const childFromTopController = new BotWorktreeLineageController({
      getStore: () => store,
      getDb: () => null,
      resolveWorkspace: async () => ({ kind: 'worktree', worktree: topRow }),
      showTerminal: async () => ({ worktreeId: topId }),
      getSessionWorkspaceKey: async () => {
        throw new Error('unused')
      }
    })
    vi.spyOn(childFromTopController, 'readStoreInstallationId').mockResolvedValue(INST_ALPHA)
    const nestedUnderTop = await childFromTopController.resolveCreate({
      parentWorktree: topId,
      callerTerminalHandle: 'term-top'
    })
    expect(nestedUnderTop).toMatchObject({
      kind: 'lineage',
      botOwner: {
        installationId: INST_ALPHA,
        botId: AGENT_NOVA_ID,
        how: 'created',
        placement: 'top-level'
      }
    })

    // Profile reload preserves folder botOwner.placement and orchestrationProvenance across restarts.
    const topLevelFolder: FolderWorkspace = {
      ...makeFolder('folder-top-level'),
      orchestrationProvenance: dispatch,
      botOwner: {
        installationId: INST_ALPHA,
        botId: AGENT_NOVA_ID,
        how: 'created',
        placement: 'top-level'
      }
    }
    const reloaded = normalizeFolderWorkspaces(
      [topLevelFolder],
      [stub({ id: 'pg-demo', name: 'Demo', parentPath: '/folders', connectionId: null })]
    )
    expect(reloaded[0]?.botOwner).toEqual(topLevelFolder.botOwner)
    expect(reloaded[0]?.orchestrationProvenance).toEqual(dispatch)
  })
})
