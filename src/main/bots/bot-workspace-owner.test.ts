import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { BotWorktreeLineageController } from '../runtime/workspaces/lineage/runtime-bot-worktree-lineage-controller'
import { OrcaRuntimeWithCreateManagedWorktree } from '../runtime/workspaces/creation/workspace-creation'
import { OrcaRuntimeWithListManagedWorktrees } from '../runtime/workspaces/managed-workspace-operations'
import { WORKTREE_SHOW_METHOD } from '../runtime/rpc/methods/workspaces/worktree-show-method'
import { botOwnerOf, readHostBotWorkspacePlace } from './bot-workspace-place'
import { buildRuntimeWorktreePsSummaries } from '../runtime/workspaces/process-listing/runtime-worktree-ps-summaries'
import { collectAgentWorkspaceSet } from '../runtime/workspaces/process-listing/agent-workspace-set'
import { recordCreatedWorktreeLineage } from '../runtime/workspaces/lineage/runtime-worktree-lineage-recording'
import { updateRuntimeManagedWorktreeMetadata } from '../runtime/workspaces/metadata/runtime-managed-worktree-metadata'
import type { ResolvedWorkspaceParent } from '../runtime/workspaces/lineage/runtime-worktree-lineage-resolution'
import { BOT_TAKE_OVER_METHOD } from '../runtime/rpc/methods/bots-take-over'
import { withTeammateLists } from './team-share/teammate-workspace-lists'
import * as teammateWorkspaceView from './team-share/teammate-workspace-view'
import * as botChatSession from './bot-chat-session'
import { mergeWorktree } from '../ipc/worktrees/metadata/worktree-metadata-merge'
import { getBotHiddenWorktreeIdentities } from '../../shared/bots/bot-homes'
import { buildBotWorkerOwners } from '../../shared/sidebar-list/sidebar-reveal-target'
import { getWorktreeHostIdentity } from '../../shared/worktree/host-qualified-identity'
import { getFolderWorkspaceHostIdentity } from '../../shared/folder-workspaces/folder-workspace-worktree'
import { normalizeFolderWorkspaces } from '../../shared/folder-workspaces/folder-workspaces'
import { makeTestBot } from './bot.test-fixture'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { WorkspaceBotOwner, Worktree } from '../../shared/worktree/types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { WorkspaceLineage, WorktreeLineage } from '../../shared/worktree/lineage-types'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { ResolvedWorktree } from '../runtime/workspaces/catalog/runtime-worktree-path-identity'
import type { Bot } from '../../shared/bot-types'
import type { RpcMethod } from '../runtime/rpc/core'

const INST_ALPHA = 'inst-alpha'
const INST_BETA = 'inst-beta'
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

describe('durable workspace botOwner (step 1)', () => {
  it('stamps top-level worker creates without forced nesting, inherits on sub-workers, and hides/reveals them', async () => {
    const workerId = 'repo-demo::/work/wt-worker'
    const topLevelId = 'repo-demo::/work/wt-top-level'
    const subWorkerId = 'repo-demo::/work/wt-sub-worker'
    const { store, metas } = makeInMemoryStore()

    const worktreeRows = new Map<string, ResolvedWorktree>([
      [workerId, makeWorktreeRow(workerId)],
      [topLevelId, makeWorktreeRow(topLevelId)],
      [subWorkerId, makeWorktreeRow(subWorkerId)]
    ])
    const terminalWorktree = new Map<string, string>([
      ['term-bot-home', `folder:${HOME_NOVA}`],
      ['term-worker', workerId],
      ['term-top-level', topLevelId]
    ])

    const controller = new BotWorktreeLineageController({
      getStore: () => store,
      getDb: () => null,
      resolveWorkspace: async (selector) => {
        const raw = selector.startsWith('id:') ? selector.slice(3) : selector
        if (raw.startsWith('folder:')) {
          const folder = store.getFolderWorkspace!(raw.slice('folder:'.length))
          if (folder) {
            return { kind: 'folder', folder, hostId: 'local' }
          }
        }
        const wt = worktreeRows.get(raw)
        if (wt) {
          return { kind: 'worktree', worktree: wt }
        }
        throw new Error('selector_not_found')
      },
      showTerminal: async (handle) => ({ worktreeId: terminalWorktree.get(handle)! }),
      getSessionWorkspaceKey: async () => {
        throw new Error('not_used')
      }
    })
    vi.spyOn(controller, 'readStoreInstallationId').mockResolvedValue(INST_ALPHA)

    const createdStamp = { installationId: INST_ALPHA, botId: BOT_NOVA_ID, how: 'created' } as const
    const topStamp = { ...createdStamp, placement: 'top-level' } as const

    const workerRes = await controller.resolveCreate({
      parentWorkspace: `folder:${HOME_NOVA}`,
      callerTerminalHandle: 'term-bot-home'
    })
    expect(workerRes.botOwner).toEqual(createdStamp)
    metas[workerId] = makeMeta(workerId, { botOwner: workerRes.botOwner })

    const topRes = await controller.resolveCreate({
      noParent: true,
      callerTerminalHandle: 'term-worker'
    })
    expect(topRes.kind).toBe('none')
    expect(topRes.botOwner).toEqual(topStamp)
    metas[topLevelId] = makeMeta(topLevelId, { botOwner: topRes.botOwner })

    const subRes = await controller.resolveCreate({
      noParent: true,
      callerTerminalHandle: 'term-top-level'
    })
    expect(subRes.kind).toBe('none')
    expect(subRes.botOwner).toEqual(topStamp)

    const topRow = mergeWorktree(
      'repo-demo',
      {
        path: '/work/wt-top-level',
        head: 'a',
        branch: 'feat',
        isBare: false,
        isMainWorktree: false
      },
      metas[topLevelId]
    )
    const subRow = makeWorktreeRow(subWorkerId, { botOwner: subRes.botOwner })
    const legacyTopRow = makeWorktreeRow('repo-demo::/work/wt-legacy-top', {
      botOwner: createdStamp
    })
    const humanRow = makeWorktreeRow('repo-demo::/work/wt-human')
    const homeNova = store.getFolderWorkspace!(HOME_NOVA)!

    const rows = [topRow, subRow, legacyTopRow, humanRow]
    const hidden = getBotHiddenWorktreeIdentities([homeNova], new Map(), {
      rows,
      owners: [{ botId: BOT_NOVA_ID, hostId: 'local', installationId: INST_ALPHA }]
    })
    const ids = rows.map(getWorktreeHostIdentity)
    expect(ids.map((id) => hidden.has(id))).toEqual([true, true, true, false])

    const owner = {
      kind: 'bot' as const,
      entryKey: `local/${BOT_NOVA_ID}`,
      home: homeNova,
      botId: BOT_NOVA_ID,
      hostId: 'local' as const,
      installationId: INST_ALPHA,
      hidden: false,
      hostDown: false
    }
    const reveal = buildBotWorkerOwners([owner], new Map(), rows)
    expect(ids.map((i) => reveal.get(i)?.entryKey ?? null)).toEqual([
      owner.entryKey,
      owner.entryKey,
      owner.entryKey,
      null
    ])
  })

  it('keeps the dispatch task and run on a new-top-level worker create via worktree show without nesting', async () => {
    const { store } = makeInMemoryStore()
    const folder = makeFolder(HOME_NOVA)
    const controller = new BotWorktreeLineageController({
      getStore: () => store,
      getDb: () => null,
      resolveWorkspace: async () => ({ kind: 'folder', folder, hostId: 'local' }),
      showTerminal: async () => ({ worktreeId: `folder:${HOME_NOVA}` }),
      getSessionWorkspaceKey: async () => `folder:${HOME_NOVA}`
    })
    vi.spyOn(controller, 'readStoreInstallationId').mockResolvedValue(INST_ALPHA)
    const dispatch = { taskId: 'task-1', orchestrationRunId: 'run-1' }
    const req = { noParent: true, callerTerminalHandle: 'term', orchestrationContext: dispatch }
    const res = await controller.resolveCreate(req)
    expect(res).toMatchObject({ kind: 'none', botOwner: { placement: 'top-level' } })
    const row = makeWorktreeRow('repo-demo::/work/wt-home-top', {
      orchestrationProvenance: res.orchestrationProvenance
    })
    expect(recordCreatedWorktreeLineage(store, row, res).workspaceLineage).toBeNull()
    const raw = await OrcaRuntimeWithListManagedWorktrees.prototype.showManagedWorktree.call(
      stub({ store, resolveWorkspaceSelector: async () => row }),
      `id:${row.id}`
    )
    expect(raw.workspaceLineage).toBeNull()
    const { worktree: shown } = await WORKTREE_SHOW_METHOD.handler(
      { worktree: `id:${row.id}` },
      stub({ runtime: { showManagedWorktree: async () => raw, readBotWorkspacePlace: () => null } })
    )
    expect(shown.workspaceLineage).toMatchObject(dispatch)
    expect('parentWorkspaceKey' in (shown.workspaceLineage ?? {})).toBe(false)
  })

  it('stamps the acting member bot on a group-home create and never stamps a human workspace', async () => {
    const humanId = 'repo-demo::/work/wt-human-own'
    const { store } = makeInMemoryStore({ metas: { [humanId]: makeMeta(humanId) } })
    const controller = new BotWorktreeLineageController({
      getStore: () => store,
      getDb: () => null,
      resolveWorkspace: async (selector) => {
        const raw = selector.startsWith('id:') ? selector.slice(3) : selector
        if (raw.startsWith('folder:')) {
          return {
            kind: 'folder',
            folder: store.getFolderWorkspace!(raw.slice('folder:'.length))!,
            hostId: 'local'
          }
        }
        return { kind: 'worktree', worktree: makeWorktreeRow(raw) }
      },
      showTerminal: async (handle) => ({
        worktreeId: handle === 'term-human' ? humanId : `folder:${HOME_GROUP}`
      }),
      getSessionWorkspaceKey: async () => `folder:${HOME_GROUP}`,
      groupHomeMemberBot: (key, sessionId) =>
        key === `folder:${HOME_GROUP}`
          ? sessionId === 'sess-orion'
            ? { botId: BOT_ORION_ID, folderWorkspaceId: HOME_ORION }
            : { botId: BOT_NOVA_ID, folderWorkspaceId: HOME_NOVA }
          : undefined
    })
    vi.spyOn(controller, 'readStoreInstallationId').mockResolvedValue(INST_ALPHA)

    const groupRes = await controller.resolveCreate({
      parentWorkspace: `folder:${HOME_GROUP}`,
      callerAgentSessionId: 'sess-orion'
    })
    expect(groupRes.botOwner).toEqual({
      installationId: INST_ALPHA,
      botId: BOT_ORION_ID,
      how: 'created'
    })
    expect(groupRes.kind).toBe('lineage')
    if (groupRes.kind === 'lineage') {
      expect(groupRes.parent.workspaceKey).toBe(`folder:${HOME_ORION}`)
    }

    const humanChildRes = await controller.resolveCreate({
      parentWorktree: humanId,
      callerTerminalHandle: 'term-human'
    })
    expect(humanChildRes.botOwner).toBeUndefined()
    expect(store.getWorktreeMeta(humanId)?.botOwner).toBeUndefined()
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

    // Nested under the bot's home, the chain owns it too, so an explicit release leaves that parent as well.
    const homePorts = {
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
    await updateRuntimeManagedWorktreeMetadata({
      selector: `id:${workerId}`,
      updates: {
        clearBotOwner: true,
        lineage: { parentWorktree: `folder:${HOME_NOVA}`, matchFolderWorkspaces: true }
      },
      store,
      ports: homePorts
    })
    expect(metas[workerId]?.botOwner).toBeUndefined()
    expect(store.getWorkspaceLineage!(`worktree:${workerId}`)).toBeUndefined()
    expect(
      botOwnerOf(store, { workspaceId: workerId }, { ownInstallationId: INST_ALPHA })
    ).toBeNull()
  })

  it('worktree ps and teammate view see the bot on a broken chain, preserve stamp whole, and prevent re-parent widening', async () => {
    const brokenWorkerId = 'repo-demo::/work/wt-broken'
    const orionStampedId = 'repo-demo::/work/wt-orion-reparented'
    const humanDraggedId = 'repo-demo::/work/wt-human-dragged'
    const legacyWorkerId = 'repo-demo::/work/wt-legacy-chain'
    const novaStamp: WorkspaceBotOwner = {
      installationId: INST_ALPHA,
      botId: BOT_NOVA_ID,
      how: 'created'
    }
    const orionStamp: WorkspaceBotOwner = {
      installationId: INST_ALPHA,
      botId: BOT_ORION_ID,
      how: 'created'
    }
    const { store } = makeInMemoryStore({
      metas: {
        [brokenWorkerId]: makeMeta(brokenWorkerId, { botOwner: novaStamp }),
        [orionStampedId]: makeMeta(orionStampedId, { botOwner: orionStamp }),
        [humanDraggedId]: makeMeta(humanDraggedId),
        [legacyWorkerId]: makeMeta(legacyWorkerId)
      },
      worktreeLineage: {
        [humanDraggedId]: {
          worktreeId: humanDraggedId,
          worktreeInstanceId: `${humanDraggedId}#1`,
          parentWorktreeId: brokenWorkerId,
          parentWorktreeInstanceId: `${brokenWorkerId}#1`,
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        }
      },
      workspaceLineage: {
        [`worktree:${brokenWorkerId}`]: {
          childWorkspaceKey: `worktree:${brokenWorkerId}`,
          childInstanceId: `${brokenWorkerId}#1`,
          parentWorkspaceKey: 'worktree:repo-demo::/work/deleted-parent',
          parentInstanceId: 'deleted#9',
          origin: 'orchestration',
          capture: { source: 'orchestration-context', confidence: 'explicit' },
          createdAt: 1
        },
        [`worktree:${orionStampedId}`]: {
          childWorkspaceKey: `worktree:${orionStampedId}`,
          childInstanceId: `${orionStampedId}#1`,
          parentWorkspaceKey: `folder:${HOME_NOVA}`,
          parentInstanceId: HOME_NOVA,
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        },
        [`worktree:${legacyWorkerId}`]: {
          childWorkspaceKey: `worktree:${legacyWorkerId}`,
          childInstanceId: `${legacyWorkerId}#1`,
          parentWorkspaceKey: `folder:${HOME_NOVA}`,
          parentInstanceId: HOME_NOVA,
          origin: 'orchestration',
          capture: { source: 'orchestration-context', confidence: 'explicit' },
          createdAt: 1
        }
      }
    })

    const rows = [
      makeWorktreeRow(brokenWorkerId, { botOwner: novaStamp }),
      makeWorktreeRow(orionStampedId, { botOwner: orionStamp }),
      makeWorktreeRow(humanDraggedId),
      makeWorktreeRow(legacyWorkerId)
    ]

    const summaries = buildRuntimeWorktreePsSummaries({
      store,
      resolvedWorktrees: rows,
      platformByRepoId: new Map([['repo-demo', 'darwin']])
    })
    const psBotOf = (id: string) => [...summaries.values()].find((s) => s.worktreeId === id)?.bot
    expect(psBotOf(brokenWorkerId)).toBe('Nova')
    expect(psBotOf(legacyWorkerId)).toBe('Nova')
    expect(psBotOf(orionStampedId)).toBe('Orion')
    expect(psBotOf(humanDraggedId)).toBeUndefined()

    const novaSet = collectAgentWorkspaceSet(store, rows, BOT_NOVA_ID, INST_ALPHA)!
    expect(novaSet.keys.has(`worktree:${brokenWorkerId}`)).toBe(true)
    expect(novaSet.keys.has(`worktree:${legacyWorkerId}`)).toBe(true)
    expect(novaSet.keys.has(`worktree:${orionStampedId}`)).toBe(false)
    expect(novaSet.keys.has(`worktree:${humanDraggedId}`)).toBe(false)

    vi.spyOn(teammateWorkspaceView, 'teammateWorkspaceLists').mockResolvedValueOnce({
      set: novaSet,
      has: (id) => {
        if (!id) {
          return false
        }
        const parsed = parseWorkspaceKey(id)
        const key: WorkspaceKey =
          parsed?.type === 'folder'
            ? folderWorkspaceKey(parsed.folderWorkspaceId)
            : worktreeWorkspaceKey(parsed?.type === 'worktree' ? parsed.worktreeId : id)
        return novaSet.keys.has(key)
      },
      psRows: (page) => page
    })
    const scopedList = withTeammateLists(
      stub<RpcMethod>({
        name: 'worktree.list',
        permission: 'workspace',
        share: 'not-shared',
        params: null,
        handler: async () => ({ worktrees: rows, totalCount: rows.length })
      })
    )
    const listed = stub<{ worktrees: Worktree[] }>(await scopedList.handler({}, stub({})))
    expect(listed.worktrees.map((w) => w.id)).toEqual([brokenWorkerId, legacyWorkerId])
    expect(listed.worktrees[0]?.botOwner).toEqual(novaStamp)
  })

  it('Hand to bot stamps how=handed-over locally', async () => {
    const targetId = 'repo-demo::/work/wt-handed'
    const updates: [string, { handedOverBotOwner?: WorkspaceBotOwner }, unknown][] = []
    const runtime = {
      bots: {
        assertEnabled: () => {},
        list: () => [makeTestBot({ id: BOT_NOVA_ID, name: 'Nova', folderWorkspaceId: HOME_NOVA })],
        update: vi.fn(async () => {})
      },
      readStoreInstallationId: async () => INST_ALPHA,
      updateManagedWorktreeMeta: vi.fn(
        async (sel: string, patch: { handedOverBotOwner?: WorkspaceBotOwner }, scope: unknown) => {
          updates.push([sel, patch, scope])
          return makeWorktreeRow(targetId)
        }
      ),
      getUIState: () => ({ workspaceStatuses: [] })
    }
    vi.spyOn(botChatSession, 'runtimeBotChats').mockReturnValue(
      stub({
        sendToChat: vi.fn(async () => ({
          sessionId: 'sess-home-1',
          outcome: { kind: 'sent' },
          fingerprint: 'fp-1'
        })),
        sendToSession: vi.fn(async () => ({
          sessionId: 'sess-new-1',
          outcome: { kind: 'sent' },
          fingerprint: 'fp-2'
        }))
      })
    )

    await BOT_TAKE_OVER_METHOD.handler(
      {
        botId: BOT_NOVA_ID,
        chat: 'home',
        takeOver: { workspace: { id: targetId, name: 'Handed' }, agents: [] }
      },
      stub({ runtime, callerScope: { kind: 'owner' } })
    )
    expect(updates).toEqual([
      [
        `id:${targetId}`,
        {
          handedOverBotOwner: { installationId: INST_ALPHA, botId: BOT_NOVA_ID, how: 'handed-over' }
        },
        undefined
      ]
    ])
  })

  it('pre-upgrade unstamped worker stamps new top-level workspaces and deleted-agent stamps are ignored', async () => {
    const legacyWorkerId = 'repo-demo::/work/wt-legacy-worker'
    const deadStampedId = 'repo-demo::/work/wt-dead-bot'
    const remoteStampedId = 'repo-demo::/work/wt-remote-bot'
    const deadStamp: WorkspaceBotOwner = {
      installationId: INST_ALPHA,
      botId: 'bot-deleted',
      how: 'created'
    }
    const remoteStamp: WorkspaceBotOwner = {
      installationId: INST_BETA,
      botId: BOT_NOVA_ID,
      how: 'created'
    }
    const { store } = makeInMemoryStore({
      metas: {
        [legacyWorkerId]: makeMeta(legacyWorkerId),
        [deadStampedId]: makeMeta(deadStampedId, { botOwner: deadStamp }),
        [remoteStampedId]: makeMeta(remoteStampedId, { botOwner: remoteStamp })
      },
      workspaceLineage: {
        [`worktree:${legacyWorkerId}`]: {
          childWorkspaceKey: `worktree:${legacyWorkerId}`,
          childInstanceId: `${legacyWorkerId}#1`,
          parentWorkspaceKey: `folder:${HOME_NOVA}`,
          parentInstanceId: HOME_NOVA,
          origin: 'orchestration',
          capture: { source: 'orchestration-context', confidence: 'explicit' },
          createdAt: 1
        }
      }
    })
    const controller = new BotWorktreeLineageController({
      getStore: () => store,
      getDb: () => null,
      resolveWorkspace: async (selector) => ({
        kind: 'worktree',
        worktree: makeWorktreeRow(selector.startsWith('id:') ? selector.slice(3) : selector)
      }),
      showTerminal: async (handle) => ({
        worktreeId: handle === 'term-legacy' ? legacyWorkerId : deadStampedId
      }),
      getSessionWorkspaceKey: async () => {
        throw new Error('unused')
      }
    })
    vi.spyOn(controller, 'readStoreInstallationId').mockResolvedValue(INST_ALPHA)

    // Pre-upgrade worker (no stamp, linked under Nova's home) stamps its new top-level workspace.
    const topFromLegacy = await controller.resolveCreate({
      noParent: true,
      callerTerminalHandle: 'term-legacy'
    })
    expect(topFromLegacy.kind).toBe('none')
    expect(topFromLegacy.botOwner).toEqual({
      installationId: INST_ALPHA,
      botId: BOT_NOVA_ID,
      how: 'created',
      placement: 'top-level'
    })

    // Deleted agent's stamp is ignored on read and never inherited onto new workspaces.
    expect(
      botOwnerOf(store, { workspaceId: deadStampedId }, { ownInstallationId: INST_ALPHA })
    ).toBeNull()
    expect(readHostBotWorkspacePlace(store, deadStampedId)).toBeNull()
    const fromDead = await controller.resolveCreate({
      noParent: true,
      callerTerminalHandle: 'term-dead'
    })
    expect(fromDead.botOwner).toBeUndefined()

    // A remote store's stamp remains live on a headless server with zero local bots.
    const { store: headlessStore } = makeInMemoryStore({
      bots: [],
      folders: [],
      metas: { [remoteStampedId]: makeMeta(remoteStampedId, { botOwner: remoteStamp }) }
    })
    expect(
      botOwnerOf(headlessStore, { workspaceId: remoteStampedId }, { ownInstallationId: INST_ALPHA })
    ).toEqual({ kind: 'bot', ...remoteStamp })

    // Legacy unstamped workspace still hides via parent-chain walk, and Hide stops at an unmatched stamp boundary like Reveal.
    const homeNova = makeFolder(HOME_NOVA)
    const unstampedChild = makeWorktreeRow('repo-demo::/work/wt-old-server')
    const unmatchedStamped = makeWorktreeRow('repo-demo::/work/wt-unmatched-stamped', {
      botOwner: { installationId: INST_ALPHA, botId: 'bot-deleted', how: 'created' }
    })
    const childOfUnmatched = makeWorktreeRow('repo-demo::/work/wt-child-of-unmatched')
    const childrenByParent = new Map<string, readonly Worktree[]>([
      [getFolderWorkspaceHostIdentity(homeNova), [unstampedChild, unmatchedStamped]],
      [getWorktreeHostIdentity(unmatchedStamped), [childOfUnmatched]]
    ])
    const hidden = getBotHiddenWorktreeIdentities([homeNova], childrenByParent, {
      rows: [unstampedChild, unmatchedStamped, childOfUnmatched],
      owners: [{ botId: BOT_NOVA_ID, hostId: 'local', installationId: INST_ALPHA }]
    })
    expect(hidden.has(getWorktreeHostIdentity(unstampedChild))).toBe(true)
    expect(hidden.has(getWorktreeHostIdentity(unmatchedStamped))).toBe(false)
    expect(hidden.has(getWorktreeHostIdentity(childOfUnmatched))).toBe(false)

    // Profile load preserves valid folder botOwner stamps across restarts.
    const handedFolder = makeFolder('folder-handed', {
      installationId: INST_ALPHA,
      botId: BOT_NOVA_ID,
      how: 'handed-over'
    })
    const reloaded = normalizeFolderWorkspaces(
      [handedFolder],
      [stub({ id: 'pg-demo', name: 'Demo', parentPath: '/folders', connectionId: null })]
    )
    expect(reloaded[0]?.botOwner).toEqual(handedFolder.botOwner)
  })

  it('createManagedWorktree persists botOwner from lineage resolution on folder and git repos', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'orca-bot-owner-create-'))
    const repoPath = join(tmpRoot, 'repo')
    const wsDir = join(tmpRoot, 'workspaces')
    try {
      execFileSync('git', ['init', '-b', 'main', repoPath], { stdio: 'ignore' })
      execFileSync('git', ['-C', repoPath, 'config', 'user.email', 'test@example.com'])
      execFileSync('git', ['-C', repoPath, 'config', 'user.name', 'Test'])
      execFileSync('git', ['-C', repoPath, 'commit', '--allow-empty', '-m', 'init'], {
        stdio: 'ignore'
      })

      const stamp: WorkspaceBotOwner = {
        installationId: INST_ALPHA,
        botId: BOT_NOVA_ID,
        how: 'created'
      }
      const prov = { taskId: 'task-save', orchestrationRunId: 'run-save' }
      const { store, metas } = makeInMemoryStore({ workspaceDir: wsDir })
      const folderRepo = {
        id: 'repo-folder',
        kind: 'folder' as const,
        displayName: 'Folder Project',
        path: tmpRoot
      }
      const gitRepo = {
        id: 'repo-git',
        displayName: 'Git Project',
        path: repoPath
      }

      const host = Object.assign(
        stub<Record<string, unknown>>(
          Object.create(OrcaRuntimeWithCreateManagedWorktree.prototype)
        ),
        {
          authoritativeWindowId: null,
          ptyController: null,
          workspaceLifecycle: undefined,
          requireStore: () => store,
          resolveRepoSelector: async (sel: string) =>
            sel === folderRepo.id ? folderRepo : gitRepo,
          resolveLineageForWorktreeCreate: async () => ({
            kind: 'none' as const,
            botOwner: stamp,
            orchestrationProvenance: prov
          }),
          recordCreatedWorktreeLineage: () => ({}),
          notifyActivateWorktree: () => {},
          invalidateResolvedWorktreeCache: () => {},
          invalidateWorktreeScanCacheForRepo: () => {},
          notifyWorktreesChanged: () => {},
          emitWorktreeLifecycle: () => {},
          getLocalGitExecutionOptionArgs: () => [undefined],
          getHostedReviewExecutionOptions: () => undefined,
          resolveRemoteTrackingBase: async () => null,
          hasRemoteTrackingRef: async () => false,
          getOrStartRemoteTrackingBaseRefresh: async () => ({ status: 'skipped' as const }),
          fetchRemoteWithCache: async () => {},
          localWorktreeTerminalPorts: () => ({
            canSpawn: false,
            spawn: async () => {
              throw new Error('unused')
            },
            activate: () => {}
          })
        }
      )

      const expected = { botOwner: stamp, orchestrationProvenance: prov }
      const create = (extra: Record<string, unknown>) =>
        OrcaRuntimeWithCreateManagedWorktree.prototype.createManagedWorktree.call(
          stub(host),
          stub({
            setupDecision: 'skip',
            activate: false,
            runHooks: false,
            lineage: { noParent: true, orchestrationContext: prov },
            ...extra
          })
        )
      const createdFolder = await create({ repoSelector: folderRepo.id, name: 'worker-folder-ws' })
      expect(createdFolder.worktree).toMatchObject(expected)
      expect(metas[createdFolder.worktree.id]).toMatchObject(expected)

      const createdGit = await create({
        repoSelector: gitRepo.id,
        name: 'worker-git-ws',
        baseBranch: 'main'
      })
      expect(createdGit.worktree).toMatchObject(expected)
      expect(metas[createdGit.worktree.id]).toMatchObject(expected)
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
