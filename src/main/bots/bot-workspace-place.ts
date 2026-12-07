// Host-side synchronous O(1)-per-hop lookup of where a workspace sits relative to bots.
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import {
  isCrossStoreParentBotOwned,
  type BotWorkspacePlace
} from '../../shared/bots/bot-spawned-agent-mute'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type {
  AutomationWorkspaceProvenance,
  WorkspaceBotOwner,
  Worktree
} from '../../shared/worktree/types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

const REMOTE_BOT_HOME = '\0remote-bot-home'

export type ResolvedWorkspaceBotOwner =
  | { kind: 'bot'; installationId?: string; botId: string; how?: WorkspaceBotOwner['how'] }
  | { kind: 'home'; folderWorkspaceId: string }
  | { kind: 'remote-bot' }

export type BotWorkspacePlaceStore = {
  getSettings?: () => { botsEnabled?: boolean } | undefined
  getBots?: () => readonly (Pick<Bot, 'folderWorkspaceId'> & { id?: string })[]
  getFolderWorkspace?: (
    id: string
  ) => Pick<FolderWorkspace, 'id' | 'isArchived' | 'botOwner'> | undefined
  getFolderWorkspaces?: () => readonly Pick<FolderWorkspace, 'id' | 'isArchived' | 'botOwner'>[]
  getWorktreeMeta?: (
    id: string
  ) => Pick<WorktreeMeta, 'instanceId' | 'botOwner' | 'automationProvenance'> | undefined
  peekWorktreeMetaForHost?: (
    id: string,
    executionHostId: ExecutionHostId
  ) => Pick<WorktreeMeta, 'instanceId' | 'botOwner' | 'automationProvenance'> | undefined
  listAutomations?: () => readonly Pick<Automation, 'id' | 'bot'>[]
} & Partial<
  Pick<
    RuntimeStore,
    | 'getWorktreeLineage'
    | 'getAllWorktreeLineage'
    | 'getWorkspaceLineage'
    | 'getAllWorkspaceLineage'
    | 'getCrossStoreWorkspaceLineage'
    | 'getAllCrossStoreWorkspaceLineage'
  >
>

type BotOwnerRow = Pick<
  Worktree,
  'id' | 'hostId' | 'instanceId' | 'botOwner' | 'automationProvenance'
> & { parentWorktreeId?: string | null; lineage?: { origin?: string } | null }

export type BotOwnerWorkspaceInput = {
  workspaceId: string
  executionHostId?: ExecutionHostId
  botOwner?: WorkspaceBotOwner
  automationProvenance?: Pick<AutomationWorkspaceProvenance, 'automationId'>
  instanceId?: string
  parentWorktreeId?: string | null
  lineageOrigin?: string
}

/** One host-side resolver: record stamp, else automation's bot, else legacy parent-chain walk. */
export function botOwnerOf(
  store: BotWorkspacePlaceStore | null | undefined,
  workspace: BotOwnerWorkspaceInput,
  options: {
    ownInstallationId?: string
    readExtraHomeFolderIds?: () => readonly string[]
    rowsByWorktreeId?: ReadonlyMap<string, BotOwnerRow>
    automationsById?: ReadonlyMap<string, Pick<Automation, 'id' | 'bot'>>
  } = {}
): ResolvedWorkspaceBotOwner | null {
  if (!store || store.getSettings?.()?.botsEnabled === false) {
    return null
  }
  const executionHostId = workspace.executionHostId ?? LOCAL_EXECUTION_HOST_ID
  const botByHome = new Map<string, Pick<Bot, 'folderWorkspaceId'> & { id?: string }>()
  for (const bot of store.getBots?.() ?? []) {
    botByHome.set(folderWorkspaceKey(bot.folderWorkspaceId), bot)
  }
  const extraHomes = new Set<string>(
    (options.readExtraHomeFolderIds?.() ?? []).map((id) => folderWorkspaceKey(id))
  )
  const startScope = parseWorkspaceKey(workspace.workspaceId)
  const startWorktreeId =
    startScope?.type === 'worktree' ? startScope.worktreeId : workspace.workspaceId
  const startKey: WorkspaceKey =
    startScope?.type === 'folder'
      ? folderWorkspaceKey(startScope.folderWorkspaceId)
      : worktreeWorkspaceKey(startWorktreeId)

  const readMeta = (worktreeId: string) =>
    store.peekWorktreeMetaForHost
      ? store.peekWorktreeMetaForHost(worktreeId, executionHostId)
      : store.getWorktreeMeta?.(worktreeId)
  const readFolder = (folderId: string) =>
    store.getFolderWorkspace
      ? store.getFolderWorkspace(folderId)
      : store.getFolderWorkspaces?.().find((folder) => folder.id === folderId)

  const stampOf = (key: string): WorkspaceBotOwner | undefined => {
    const scope = parseWorkspaceKey(key)
    return scope?.type === 'folder'
      ? readFolder(scope.folderWorkspaceId)?.botOwner
      : scope?.type === 'worktree'
        ? (options.rowsByWorktreeId?.get(scope.worktreeId)?.botOwner ??
          readMeta(scope.worktreeId)?.botOwner)
        : undefined
  }
  const startRow =
    startScope?.type === 'folder' ? undefined : options.rowsByWorktreeId?.get(startWorktreeId)
  const startMeta = startScope?.type === 'folder' ? undefined : readMeta(startWorktreeId)
  const stamp = workspace.botOwner ?? stampOf(startKey)
  if (stamp) {
    return { kind: 'bot', ...stamp }
  }
  const automationId =
    workspace.automationProvenance?.automationId ??
    startRow?.automationProvenance?.automationId ??
    startMeta?.automationProvenance?.automationId
  const autoBotId = automationId
    ? (
        options.automationsById?.get(automationId) ??
        store.listAutomations?.().find((auto) => auto.id === automationId)
      )?.bot?.botId
    : undefined
  if (autoBotId) {
    return {
      kind: 'bot',
      ...(options.ownInstallationId ? { installationId: options.ownInstallationId } : {}),
      botId: autoBotId,
      how: 'created'
    }
  }
  const homeOwnerOf = (key: string): ResolvedWorkspaceBotOwner | null => {
    const bot = botByHome.get(key)
    if (bot) {
      return bot.id
        ? {
            kind: 'bot',
            ...(options.ownInstallationId ? { installationId: options.ownInstallationId } : {}),
            botId: bot.id
          }
        : { kind: 'home', folderWorkspaceId: bot.folderWorkspaceId }
    }
    if (extraHomes.has(key)) {
      const parsed = parseWorkspaceKey(key)
      return {
        kind: 'home',
        folderWorkspaceId: parsed?.type === 'folder' ? parsed.folderWorkspaceId : key
      }
    }
    return null
  }
  const direct = homeOwnerOf(startKey)
  if (direct) {
    return direct
  }
  let activeFolderIds: Set<string> | null | undefined
  const isActiveFolder = (folderId: string): boolean => {
    if (store.getFolderWorkspace) {
      const folder = store.getFolderWorkspace(folderId)
      return folder !== undefined && !folder.isArchived
    }
    if (activeFolderIds === undefined) {
      const folders = store.getFolderWorkspaces?.()
      activeFolderIds = folders
        ? new Set(folders.filter((f) => !f.isArchived).map((f) => f.id))
        : null
    }
    return activeFolderIds === null || activeFolderIds.has(folderId)
  }
  const instanceIdOf = (worktreeId: string): string | undefined =>
    worktreeId === startWorktreeId && workspace.instanceId !== undefined
      ? workspace.instanceId
      : (readMeta(worktreeId)?.instanceId ?? options.rowsByWorktreeId?.get(worktreeId)?.instanceId)
  const parentOf = (key: string): string | undefined => {
    const scope = parseWorkspaceKey(key)
    if (!scope) {
      return undefined
    }
    const workspaceKey: WorkspaceKey =
      scope.type === 'folder'
        ? folderWorkspaceKey(scope.folderWorkspaceId)
        : worktreeWorkspaceKey(scope.worktreeId)
    const childInstanceId =
      scope.type === 'folder' ? scope.folderWorkspaceId : instanceIdOf(scope.worktreeId)
    if (scope.type === 'worktree') {
      const wtEdge = store.getWorktreeLineage
        ? store.getWorktreeLineage(scope.worktreeId)
        : store.getAllWorktreeLineage?.()[scope.worktreeId]
      if (wtEdge) {
        if (
          wtEdge.origin !== 'manual' &&
          (!wtEdge.worktreeInstanceId || wtEdge.worktreeInstanceId === childInstanceId) &&
          (!wtEdge.parentWorktreeInstanceId ||
            wtEdge.parentWorktreeInstanceId === instanceIdOf(wtEdge.parentWorktreeId))
        ) {
          return worktreeWorkspaceKey(wtEdge.parentWorktreeId)
        }
      } else {
        const row = options.rowsByWorktreeId?.get(scope.worktreeId)
        const inlineParent =
          scope.worktreeId === startWorktreeId
            ? (workspace.parentWorktreeId ?? row?.parentWorktreeId)
            : row?.parentWorktreeId
        const inlineOrigin =
          scope.worktreeId === startWorktreeId
            ? (workspace.lineageOrigin ?? row?.lineage?.origin)
            : row?.lineage?.origin
        if (inlineParent && inlineOrigin !== 'manual') {
          return worktreeWorkspaceKey(inlineParent)
        }
      }
    }
    const wsEdge = store.getWorkspaceLineage
      ? store.getWorkspaceLineage(workspaceKey)
      : store.getAllWorkspaceLineage?.()[workspaceKey]
    if (wsEdge && (!wsEdge.childInstanceId || wsEdge.childInstanceId === childInstanceId)) {
      const parentScope = parseWorkspaceKey(wsEdge.parentWorkspaceKey)
      if (
        parentScope?.type === 'folder' &&
        (!wsEdge.parentInstanceId || wsEdge.parentInstanceId === parentScope.folderWorkspaceId) &&
        isActiveFolder(parentScope.folderWorkspaceId)
      ) {
        return wsEdge.parentWorkspaceKey
      }
      if (
        parentScope?.type === 'worktree' &&
        wsEdge.origin !== 'manual' &&
        (!wsEdge.parentInstanceId ||
          wsEdge.parentInstanceId === instanceIdOf(parentScope.worktreeId))
      ) {
        return wsEdge.parentWorkspaceKey
      }
    }
    const csEdge = store.getCrossStoreWorkspaceLineage
      ? store.getCrossStoreWorkspaceLineage(workspaceKey)
      : store.getAllCrossStoreWorkspaceLineage?.()[workspaceKey]
    return csEdge &&
      (scope.type === 'folder' || csEdge.childInstanceId === childInstanceId) &&
      isCrossStoreParentBotOwned(csEdge)
      ? REMOTE_BOT_HOME
      : undefined
  }

  const seen = new Set<string>([startKey])
  for (
    let current = parentOf(startKey);
    current && !seen.has(current);
    current = parentOf(current)
  ) {
    if (current === REMOTE_BOT_HOME) {
      return { kind: 'remote-bot' }
    }
    const homeOwner = homeOwnerOf(current)
    if (homeOwner) {
      return homeOwner
    }
    const curStamp = stampOf(current)
    if (curStamp) {
      return { kind: 'bot', ...curStamp }
    }
    seen.add(current)
  }
  return null
}

/** Where a workspace sits among this host's bots (or a paired host's bot via stamp or lineage). */
export function readHostBotWorkspacePlace(
  store: BotWorkspacePlaceStore | null | undefined,
  workspaceId: string,
  executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID,
  readExtraHomeFolderIds?: () => readonly string[]
): BotWorkspacePlace {
  if (!store || store.getSettings?.()?.botsEnabled === false) {
    return null
  }
  const scope = parseWorkspaceKey(workspaceId)
  const key =
    scope?.type === 'folder'
      ? folderWorkspaceKey(scope.folderWorkspaceId)
      : worktreeWorkspaceKey(scope?.type === 'worktree' ? scope.worktreeId : workspaceId)
  const isHome =
    (store.getBots?.() ?? []).some((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === key) ||
    (readExtraHomeFolderIds?.() ?? []).some((id) => folderWorkspaceKey(id) === key)
  if (isHome) {
    return 'home'
  }
  return botOwnerOf(store, { workspaceId, executionHostId }, { readExtraHomeFolderIds }) !== null
    ? 'below-home'
    : null
}
