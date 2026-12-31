// Host-side synchronous O(1)-per-hop lookup of where a workspace sits relative to bots.
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import {
  isCrossStoreParentBotOwned,
  type BotWorkspacePlace
} from '#shared/bots/work/bot-spawned-agent-mute'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import type { Bot } from '#shared/bot-types'
import type { WorkspaceBotOwner, Worktree } from '#shared/worktree/types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { knownHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'

const REMOTE_BOT_HOME = '\0remote-bot-home'

type ResolvedWorkspaceBotOwner =
  | {
      kind: 'bot'
      installationId?: string
      botId: string
      how?: WorkspaceBotOwner['how']
      placement?: WorkspaceBotOwner['placement']
      originChatSessionId?: WorkspaceBotOwner['originChatSessionId']
    }
  | { kind: 'home'; folderWorkspaceId: string }
  | { kind: 'remote-bot' }

export type BotWorkspacePlaceStore = {
  getSettings?: () => { botsEnabled?: boolean } | undefined
  getBots?: () => readonly (Pick<Bot, 'folderWorkspaceId'> & { id?: string })[]
} & Pick<
  RuntimeStore,
  | 'getFolderWorkspace'
  | 'peekWorktreeMetaForHost'
  | 'getWorktreeLineage'
  | 'getWorkspaceLineage'
  | 'getCrossStoreWorkspaceLineage'
>

type BotOwnerRow = Pick<Worktree, 'id' | 'hostId' | 'instanceId' | 'botOwner'> & {
  parentWorktreeId?: string | null
  lineage?: { origin?: string } | null
}

type BotOwnerWorkspaceInput = {
  workspaceId: string
  executionHostId?: ExecutionHostId
  botOwner?: WorkspaceBotOwner
  instanceId?: string
  parentWorktreeId?: string | null
  lineageOrigin?: string
}

export function indexWorkspaceBots(store: BotWorkspacePlaceStore) {
  const bots = store.getBots?.() ?? []
  const botByHome = new Map<string, Pick<Bot, 'folderWorkspaceId'> & { id?: string }>()
  for (const bot of bots) {
    botByHome.set(folderWorkspaceKey(bot.folderWorkspaceId), bot)
  }
  const liveBotIds = store.getBots ? new Set(bots.flatMap((bot) => (bot.id ? [bot.id] : []))) : null
  return { botByHome, liveBotIds }
}

/** Reads a workspace's parent: its worktree edge, else its workspace edge, else another store's bot. */
function parentKeyReader(
  store: BotWorkspacePlaceStore,
  start: BotOwnerWorkspaceInput,
  rowOf: (worktreeId: string) => BotOwnerRow | undefined,
  instanceIdOf: (worktreeId: string) => string | undefined
): (key: string) => string | undefined {
  const worktreeParent = (worktreeId: string, instanceId: string | undefined) => {
    const edge = store.getWorktreeLineage(worktreeId)
    if (edge) {
      const holds =
        edge.origin !== 'manual' &&
        (!edge.worktreeInstanceId || edge.worktreeInstanceId === instanceId) &&
        (!edge.parentWorktreeInstanceId ||
          edge.parentWorktreeInstanceId === instanceIdOf(edge.parentWorktreeId))
      return holds ? worktreeWorkspaceKey(edge.parentWorktreeId) : undefined
    }
    const row = rowOf(worktreeId)
    const given = worktreeId === start.workspaceId ? start : undefined
    const parentId = given?.parentWorktreeId ?? row?.parentWorktreeId
    const origin = given?.lineageOrigin ?? row?.lineage?.origin
    return parentId && origin !== 'manual' ? worktreeWorkspaceKey(parentId) : undefined
  }

  const workspaceParent = (key: WorkspaceKey, instanceId: string | undefined) => {
    const edge = store.getWorkspaceLineage(key)
    if (!edge || (edge.childInstanceId && edge.childInstanceId !== instanceId)) {
      return undefined
    }
    const parent = parseWorkspaceKey(edge.parentWorkspaceKey)
    if (parent?.type === 'folder') {
      const { folderWorkspaceId } = parent
      if (edge.parentInstanceId && edge.parentInstanceId !== folderWorkspaceId) {
        return undefined
      }
      const folder = store.getFolderWorkspace(folderWorkspaceId)
      return folder && !folder.isArchived ? edge.parentWorkspaceKey : undefined
    }
    const holds =
      parent?.type === 'worktree' &&
      edge.origin !== 'manual' &&
      (!edge.parentInstanceId || edge.parentInstanceId === instanceIdOf(parent.worktreeId))
    return holds ? edge.parentWorkspaceKey : undefined
  }

  return (key) => {
    const scope = parseWorkspaceKey(key)
    if (!scope) {
      return undefined
    }
    const isFolder = scope.type === 'folder'
    const workspaceKey = isFolder
      ? folderWorkspaceKey(scope.folderWorkspaceId)
      : worktreeWorkspaceKey(scope.worktreeId)
    const instanceId = isFolder ? scope.folderWorkspaceId : instanceIdOf(scope.worktreeId)
    const parent =
      (isFolder ? undefined : worktreeParent(scope.worktreeId, instanceId)) ??
      workspaceParent(workspaceKey, instanceId)
    if (parent) {
      return parent
    }
    const remote = store.getCrossStoreWorkspaceLineage(workspaceKey)
    return remote &&
      (isFolder || remote.childInstanceId === instanceId) &&
      isCrossStoreParentBotOwned(remote)
      ? REMOTE_BOT_HOME
      : undefined
  }
}

/** One host-side resolver: live record stamp, else direct home, else legacy parent-chain walk. */
export function botOwnerOf(
  store: BotWorkspacePlaceStore | null | undefined,
  workspace: BotOwnerWorkspaceInput,
  options: {
    ownInstallationId?: string
    readExtraHomeFolderIds?: () => readonly string[]
    botIndex?: ReturnType<typeof indexWorkspaceBots>
    /** Workspace rows inherit a local bot name, but only their own foreign stamp. */
    localAncestorsOnly?: true
    rowsByHostIdentity?: ReadonlyMap<string, BotOwnerRow>
  } = {}
): ResolvedWorkspaceBotOwner | null {
  if (!store || store.getSettings?.()?.botsEnabled === false) {
    return null
  }
  const ownInstallationId =
    options.ownInstallationId ?? knownHostInstallationId(getCanonicalUserDataPath())
  const executionHostId = workspace.executionHostId ?? LOCAL_EXECUTION_HOST_ID
  const { botByHome, liveBotIds } = options.botIndex ?? indexWorkspaceBots(store)
  const isLiveStamp = (
    candidate: WorkspaceBotOwner | undefined
  ): candidate is WorkspaceBotOwner => {
    if (!candidate || candidate.released) {
      return false
    }
    if (ownInstallationId && candidate.installationId !== ownInstallationId) {
      return true
    }
    return liveBotIds === null || liveBotIds.has(candidate.botId)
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
    store.peekWorktreeMetaForHost(worktreeId, executionHostId)
  const rowOf = (worktreeId: string): BotOwnerRow | undefined =>
    options.rowsByHostIdentity?.get(composeWorktreeHostIdentity(executionHostId, worktreeId))

  const stampOf = (key: string): WorkspaceBotOwner | undefined => {
    const scope = parseWorkspaceKey(key)
    return scope?.type === 'folder'
      ? store.getFolderWorkspace(scope.folderWorkspaceId)?.botOwner
      : scope?.type === 'worktree'
        ? (rowOf(scope.worktreeId)?.botOwner ?? readMeta(scope.worktreeId)?.botOwner)
        : undefined
  }
  const stamp = workspace.botOwner ?? stampOf(startKey)
  if (isLiveStamp(stamp)) {
    return { kind: 'bot', ...stamp }
  }
  const homeOwnerOf = (key: string): ResolvedWorkspaceBotOwner | null => {
    const bot = botByHome.get(key)
    if (bot) {
      return bot.id
        ? {
            kind: 'bot',
            ...(ownInstallationId ? { installationId: ownInstallationId } : {}),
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
  const instanceIdOf = (worktreeId: string): string | undefined =>
    worktreeId === startWorktreeId && workspace.instanceId !== undefined
      ? workspace.instanceId
      : (readMeta(worktreeId)?.instanceId ?? rowOf(worktreeId)?.instanceId)
  const parentOf = parentKeyReader(
    store,
    { ...workspace, workspaceId: startWorktreeId },
    rowOf,
    instanceIdOf
  )

  const seen = new Set<string>([startKey])
  for (
    let current = parentOf(startKey);
    current && !seen.has(current);
    current = parentOf(current)
  ) {
    if (current === REMOTE_BOT_HOME) {
      return options.localAncestorsOnly ? null : { kind: 'remote-bot' }
    }
    const homeOwner = homeOwnerOf(current)
    if (homeOwner) {
      return homeOwner
    }
    const curStamp = stampOf(current)
    if (isLiveStamp(curStamp)) {
      const foreign = ownInstallationId && curStamp.installationId !== ownInstallationId
      return options.localAncestorsOnly && foreign ? null : { kind: 'bot', ...curStamp }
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
  const owner = botOwnerOf(store, { workspaceId, executionHostId }, { readExtraHomeFolderIds })
  if (!owner || (owner.kind === 'bot' && owner.placement === 'top-level')) {
    return null
  }
  return 'below-home'
}
