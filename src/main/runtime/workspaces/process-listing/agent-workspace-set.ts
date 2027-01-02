// A shared agent's workspaces on this host: its home and every workspace its lineage nests under it
// (its workers' worktrees and theirs), by the same parent rules that name a `worktree.ps` row's bot.
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { createRepoRowExecutionHostLookup } from '#shared/execution-host/worktree-execution-host-resolution'
import {
  folderWorkspaceToWorktree,
  getFolderWorkspaceWorktreeHostId
} from '#shared/folder-workspaces/folder-workspace-worktree'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  workspaceKeyOfRow,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { WorkspaceBotOwner, Worktree } from '#shared/worktree/types'
import { botOwnerOf, indexWorkspaceBots } from '../../../bots/workspaces/bot-workspace-place'
import { readAllWorktreeMetaForRepo } from '../../../persistence/host-qualified-worktree-meta'
import { getCanonicalUserDataPath } from '../../../persistence/loading-store/user-data-path'
import { isWorktreeMetaOwnedByRepo } from '../../../workspaces/catalog/worktree-metadata-ownership'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { knownHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import { botHomeLookup } from './runtime-worktree-ps-summaries'

export type AgentWorkspaceSet = {
  homeKey: WorkspaceKey
  keys: ReadonlySet<WorkspaceKey>
  /** The repos its worktrees are checkouts of. */
  repoIds: ReadonlySet<string>
  /** The project groups its repos and folders sit in. */
  groupIds: ReadonlySet<string>
  /** The one its Home sits in. */
  homeGroupId?: string
}

/** Null when the bot is not on this host. */
export function collectAgentWorkspaceSet(
  store: RuntimeStore | null,
  worktrees: readonly Worktree[],
  botId: string,
  ownInstallationId?: string
): AgentWorkspaceSet | null {
  const bot = store?.getBots().find((entry) => entry.id === botId)
  if (!bot) {
    return null
  }
  const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)
  const homeOf = botHomeLookup(store, worktrees, ownInstallationId)
  const keys = new Set<WorkspaceKey>([homeKey])
  const repoIds = new Set<string>()
  const groupIds = new Set<string>()
  for (const worktree of worktrees) {
    const key = worktreeWorkspaceKey(worktree.id)
    if (homeOf(key, worktree) === homeKey) {
      keys.add(key)
      repoIds.add(worktree.repoId)
    }
  }
  for (const folder of store?.getFolderWorkspaces() ?? []) {
    const key = folderWorkspaceKey(folder.id)
    if (homeOf(key, folderWorkspaceToWorktree(folder)) === homeKey) {
      keys.add(key)
      groupIds.add(folder.projectGroupId)
    }
  }
  for (const repo of store?.getRepos() ?? []) {
    if (repoIds.has(repo.id) && repo.projectGroupId) {
      groupIds.add(repo.projectGroupId)
    }
  }
  const homeGroupId = store?.getFolderWorkspace?.(bot.folderWorkspaceId)?.projectGroupId
  return { homeKey, keys, repoIds, groupIds, homeGroupId }
}

/** Whether `id` (a row id, a bare worktree id or a workspace key) is one of the agent's workspaces. */
export function agentHasWorkspace(set: AgentWorkspaceSet, id: string | null | undefined): boolean {
  return id ? set.keys.has(workspaceKeyOfRow(id)) : false
}

/** A worker workspace of an agent, with the Task its lineage names (the Run that created it). */
export type AgentWorkerWorkspace = { key: WorkspaceKey; taskId?: string }

/** Each named agent's worker workspaces (its set less its Home), read from store metadata and lineage. */
export function collectAgentWorkerWorkspaces(
  store: RuntimeStore | null,
  botIds: readonly string[],
  ownInstallationId?: string
): Map<string, AgentWorkerWorkspace[]> {
  const byBot = new Map<string, AgentWorkerWorkspace[]>()
  if (!store || botIds.length === 0 || store.getSettings?.()?.botsEnabled === false) {
    return byBot
  }
  const named = new Set(botIds)
  const homeByBotId = new Map<string, WorkspaceKey>()
  const botByHome = new Map<WorkspaceKey, string>()
  for (const bot of store.getBots()) {
    const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)
    homeByBotId.set(bot.id, homeKey)
    if (named.has(bot.id)) {
      botByHome.set(homeKey, bot.id)
    }
  }
  if (botByHome.size === 0) {
    return byBot
  }
  const resolvedInstallationId =
    ownInstallationId ?? knownHostInstallationId(getCanonicalUserDataPath())
  const botIndex = indexWorkspaceBots(store)
  const workspaceLineage = store.getAllWorkspaceLineage()
  const worktreeLineage = store.getAllWorktreeLineage()
  const reposList = store.getRepos()
  const repos = createRepoRowExecutionHostLookup(reposList)
  const seenByBot = new Map<string, Set<WorkspaceKey>>()
  const checkedLineage = new Set<string>()

  const add = (botId: string, key: WorkspaceKey, taskId: string | undefined): void => {
    let seen = seenByBot.get(botId)
    if (seen?.has(key)) {
      return
    }
    if (!seen) {
      seen = new Set()
      seenByBot.set(botId, seen)
    }
    seen.add(key)
    let list = byBot.get(botId)
    if (!list) {
      list = []
      byBot.set(botId, list)
    }
    list.push({ key, ...(taskId ? { taskId } : {}) })
  }

  const checkWorkspace = (
    key: WorkspaceKey,
    executionHostId: ExecutionHostId | undefined,
    botOwner: WorkspaceBotOwner | undefined,
    instanceId: string | undefined,
    provenanceTaskId: string | undefined
  ): void => {
    const owner = botOwnerOf(
      store,
      { workspaceId: key, executionHostId, botOwner, instanceId },
      { ownInstallationId: resolvedInstallationId, botIndex }
    )
    const home =
      owner?.kind === 'bot' &&
      (!resolvedInstallationId ||
        !owner.installationId ||
        owner.installationId === resolvedInstallationId)
        ? homeByBotId.get(owner.botId)
        : undefined
    const botId = home && home !== key ? botByHome.get(home) : undefined
    if (botId) {
      add(botId, key, workspaceLineage[key]?.taskId ?? provenanceTaskId)
    }
  }

  for (const repo of reposList) {
    const hostId = getRepoExecutionHostId(repo)
    const ownerCount = repos.rowsFor(repo.id).length
    const repoMeta = readAllWorktreeMetaForRepo(store, repo)
    for (const worktreeId in repoMeta) {
      if (!Object.hasOwn(repoMeta, worktreeId)) {
        continue
      }
      const meta = repoMeta[worktreeId]
      const key = worktreeWorkspaceKey(worktreeId)
      const hasLineage =
        Object.hasOwn(worktreeLineage, worktreeId) || Object.hasOwn(workspaceLineage, key)
      if (hasLineage) {
        checkedLineage.add(worktreeId)
      }
      if (!isWorktreeMetaOwnedByRepo(repo, meta, ownerCount) || meta.archivedCheckout) {
        continue
      }
      // Without a live bot stamp or lineage edge, botOwnerOf cannot return a local bot.
      if (!(meta.botOwner && !meta.botOwner.released) && !hasLineage) {
        continue
      }
      checkWorkspace(
        key,
        hostId,
        meta.botOwner,
        meta.instanceId,
        meta.orchestrationProvenance?.taskId
      )
    }
  }

  const checkLineageWorktree = (worktreeId: string): void => {
    if (checkedLineage.has(worktreeId)) {
      return
    }
    checkedLineage.add(worktreeId)
    const rawMeta = store.getWorktreeMeta(worktreeId)
    if (rawMeta?.archivedCheckout) {
      return
    }
    const rawHostId = rawMeta?.hostId
    const key = worktreeWorkspaceKey(worktreeId)
    for (const repo of repos.rowsFor(getRepoIdFromWorktreeId(worktreeId))) {
      const hostId = getRepoExecutionHostId(repo)
      if (rawHostId && rawHostId !== hostId) {
        continue
      }
      if (store.peekWorktreeMetaForHost(worktreeId, hostId)?.archivedCheckout) {
        continue
      }
      checkWorkspace(key, hostId, undefined, undefined, undefined)
    }
  }

  for (const worktreeId in worktreeLineage) {
    if (Object.hasOwn(worktreeLineage, worktreeId)) {
      checkLineageWorktree(worktreeId)
    }
  }
  for (const key in workspaceLineage) {
    if (!Object.hasOwn(workspaceLineage, key)) {
      continue
    }
    const scope = parseWorkspaceKey(key)
    if (scope?.type === 'worktree') {
      checkLineageWorktree(scope.worktreeId)
    }
  }
  for (const folder of store.getFolderWorkspaces()) {
    checkWorkspace(
      folderWorkspaceKey(folder.id),
      getFolderWorkspaceWorktreeHostId(folder),
      folder.botOwner,
      undefined,
      folder.orchestrationProvenance?.taskId
    )
  }
  return byBot
}
