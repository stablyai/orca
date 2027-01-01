import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type { ItemGoneEvent } from '#shared/window-ownership/window-claim-mutations'
import { workspaceIdentityOf, type WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { Worktree } from '#shared/worktree/types'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botsRootFolder, isBotsProjectGroup } from '../../bots/workspaces/bot-home'
import { onTeamFeatureBlockChanged } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { savedWorkspaceMembershipState } from '../../persistence/profile-save-domains'
import type { RuntimeStore } from '../construction/runtime-store-contract'

export type CatalogBotGroupRef = {
  readonly id: string
  readonly folderWorkspaceId: string
  readonly name?: string
}

export function collectLocalBotIdsByHome(
  store: RuntimeStore | null,
  botGroups: readonly CatalogBotGroupRef[] = []
): Map<WorkspaceIdentity, string> {
  const existingBotIdsByHome = new Map<WorkspaceIdentity, string>()
  for (const bot of store?.getBots() ?? []) {
    const homeIdentity = workspaceIdentityOf(
      LOCAL_EXECUTION_HOST_ID,
      folderWorkspaceKey(bot.folderWorkspaceId)
    )
    existingBotIdsByHome.set(homeIdentity, bot.id)
  }
  for (const group of botGroups) {
    const homeIdentity = workspaceIdentityOf(
      LOCAL_EXECUTION_HOST_ID,
      folderWorkspaceKey(group.folderWorkspaceId)
    )
    if (!existingBotIdsByHome.has(homeIdentity)) {
      existingBotIdsByHome.set(homeIdentity, group.id)
    }
  }
  return existingBotIdsByHome
}

type CatalogBotGroupsSource = readonly CatalogBotGroupRef[] | (() => readonly CatalogBotGroupRef[])

function resolveBotGroups(source?: CatalogBotGroupsSource): readonly CatalogBotGroupRef[] {
  return typeof source === 'function' ? source() : (source ?? [])
}

export function collectLocalBotGroupHomes(
  store: RuntimeStore | null,
  botsRoot: string = botsRootFolder()
): Set<WorkspaceIdentity> {
  const homes = new Set<WorkspaceIdentity>()
  if (!store) {
    return homes
  }
  const botsProjectGroupIds = new Set(
    store
      .getProjectGroups()
      .filter((group) => isBotsProjectGroup(group, botsRoot))
      .map((group) => group.id)
  )
  if (botsProjectGroupIds.size === 0) {
    return homes
  }
  const knownBotFolderIds = new Set(
    store.getBotsIncludingPending().map((bot) => bot.folderWorkspaceId)
  )
  for (const folder of store.getFolderWorkspaces()) {
    if (
      !folder.isArchived &&
      folder.projectGroupId &&
      botsProjectGroupIds.has(folder.projectGroupId) &&
      !knownBotFolderIds.has(folder.id) &&
      (!folder.executionHostId || folder.executionHostId === LOCAL_EXECUTION_HOST_ID)
    ) {
      homes.add(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, folderWorkspaceKey(folder.id)))
    }
  }
  return homes
}

export function hasCatalogBot(
  store: RuntimeStore | null,
  botsEnabled: boolean,
  hostId: ExecutionHostId,
  homeWorkspaceKey: string,
  botId: string,
  botGroups?: CatalogBotGroupsSource
): boolean {
  if (!botsEnabled) {
    return false
  }
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    if (
      store
        ?.getBots()
        .some(
          (bot) =>
            bot.id === botId && folderWorkspaceKey(bot.folderWorkspaceId) === homeWorkspaceKey
        )
    ) {
      return true
    }
    return resolveBotGroups(botGroups).some(
      (group) =>
        group.id === botId && folderWorkspaceKey(group.folderWorkspaceId) === homeWorkspaceKey
    )
  }
  // Paired servers and shared bots live on runtime hosts whose catalog main does not own.
  return (
    parseExecutionHostId(hostId)?.kind === 'runtime' &&
    parseWorkspaceKey(homeWorkspaceKey)?.type === 'folder'
  )
}

export function isCatalogBotHome(
  store: RuntimeStore | null,
  botsEnabled: boolean,
  hostId: ExecutionHostId,
  workspaceKey: string,
  botGroups?: CatalogBotGroupsSource
): boolean {
  if (!botsEnabled || hostId !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  if (store?.getBots().some((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === workspaceKey)) {
    return true
  }
  return resolveBotGroups(botGroups).some(
    (group) => folderWorkspaceKey(group.folderWorkspaceId) === workspaceKey
  )
}

export function createCatalogBotLookup(deps: {
  readonly getStore: () => RuntimeStore | null
  readonly areBotsEnabled?: () => boolean
  readonly getLocalBotGroups?: () => readonly CatalogBotGroupRef[]
}) {
  return {
    hasBot: (hostId: ExecutionHostId, homeKey: string, botId: string) =>
      hasCatalogBot(
        deps.getStore(),
        deps.areBotsEnabled?.() !== false,
        hostId,
        homeKey,
        botId,
        deps.getLocalBotGroups
      ),
    isBotHome: (hostId: ExecutionHostId, workspaceKey: string) =>
      isCatalogBotHome(
        deps.getStore(),
        deps.areBotsEnabled?.() !== false,
        hostId,
        workspaceKey,
        deps.getLocalBotGroups
      )
  }
}

export function watchBotsDisabledForOwnership(params: {
  readonly onClientEvent: (
    listener: (event: RuntimeClientEvent) => void,
    options?: { consumesTerminalSideEffects?: boolean }
  ) => () => void
  readonly isBotsEnabled: () => boolean
  readonly onBotsDisabled: () => void
}): () => void {
  const unsubSettings = params.onClientEvent(
    (event) => {
      if (
        event.type === 'settingsChanged' &&
        event.keys.includes('botsEnabled') &&
        !params.isBotsEnabled()
      ) {
        params.onBotsDisabled()
      }
    },
    { consumesTerminalSideEffects: false }
  )
  const unsubTeamPolicy = onTeamFeatureBlockChanged(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.bots,
    (blocked) => {
      if (blocked) {
        params.onBotsDisabled()
      }
    }
  )
  return () => {
    unsubSettings()
    unsubTeamPolicy()
  }
}

export function prunePendingWorktreesForItemGone(
  pending: Map<WorkspaceIdentity, Worktree>,
  event: ItemGoneEvent
): void {
  if (event.kind === 'workspace') {
    const identity = workspaceIdentityOf(event.hostId, event.workspaceKey)
    const existing = pending.get(identity)
    if (
      existing &&
      (event.instanceId === undefined ||
        existing.instanceId === undefined ||
        existing.instanceId === event.instanceId)
    ) {
      pending.delete(identity)
    }
  } else if (event.kind === 'bot') {
    pending.delete(workspaceIdentityOf(event.hostId, event.homeWorkspaceKey))
  } else {
    for (const [identity, wt] of pending) {
      if (wt.hostId === event.hostId && wt.repoId === event.repoId) {
        pending.delete(identity)
      }
    }
  }
}

export function prunePendingWorktreesFromScan(
  pending: Map<WorkspaceIdentity, Worktree>,
  scanned: readonly Worktree[] | undefined
): void {
  if (pending.size === 0 || !scanned) {
    return
  }
  const scannedByIdentity = new Map<WorkspaceIdentity, Worktree>()
  for (const wt of scanned) {
    const hostId = normalizeExecutionHostId(wt.hostId) ?? LOCAL_EXECUTION_HOST_ID
    scannedByIdentity.set(workspaceIdentityOf(hostId, wt.id), wt)
  }
  for (const [identity, pendingRow] of pending) {
    const scannedRow = scannedByIdentity.get(identity)
    if (
      scannedRow &&
      (pendingRow.instanceId === undefined ||
        scannedRow.instanceId === undefined ||
        scannedRow.instanceId === pendingRow.instanceId)
    ) {
      pending.delete(identity)
    }
  }
}

export function watchFallbackOwnershipRows(params: {
  readonly listResolvedWorktrees: () => Promise<unknown>
  readonly hasCurrentResolvedWorktrees: () => boolean
  readonly onRefreshed: () => void
  readonly onScheduleReconcile: () => void
  readonly onClientEvent: (
    listener: (event: RuntimeClientEvent) => void,
    options?: { consumesTerminalSideEffects?: boolean }
  ) => () => void
  readonly store: RuntimeStore | null
}): () => void {
  let disposed = false
  let refreshInFlight = false
  let refreshQueued = false
  const refreshFallbackRows = (): void => {
    if (disposed) {
      return
    }
    if (refreshInFlight) {
      refreshQueued = true
      return
    }
    refreshInFlight = true
    void params
      .listResolvedWorktrees()
      .then(() => {
        if (disposed) {
          return
        }
        params.onRefreshed()
        params.onScheduleReconcile()
      })
      .catch(() => {})
      .finally(() => {
        refreshInFlight = false
        if (!disposed && refreshQueued) {
          refreshQueued = false
          refreshFallbackRows()
        }
      })
  }
  const unsubEvents = params.onClientEvent(
    (event) => {
      if (event.type === 'worktreesChanged' || event.type === 'reposChanged') {
        refreshFallbackRows()
      }
    },
    { consumesTerminalSideEffects: false }
  )
  const unsubStore = params.store?.onStateWritten?.((domains, options) => {
    if (!disposed && savedWorkspaceMembershipState(domains, options)) {
      params.onScheduleReconcile()
    }
  })
  if (!params.hasCurrentResolvedWorktrees()) {
    refreshFallbackRows()
  }
  return () => {
    disposed = true
    refreshQueued = false
    unsubEvents()
    unsubStore?.()
  }
}
