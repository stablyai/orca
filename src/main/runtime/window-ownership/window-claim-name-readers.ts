// What window titles are made of: each reader looks up one kind of name for a claim.

import path from 'node:path'
import { hostRepoCatalogSnapshotFromRepoList } from '#shared/execution-host/host-repo-catalog-snapshot'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getHostSettingOverride } from '#shared/execution-host/host-setting-overrides'
import {
  workspaceIdentityOf,
  type BotWindowClaim,
  type WorkspaceIdentity
} from '#shared/window-ownership/window-claims'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '#shared/worktree/types'
import type { CachedPairedBotRoster } from '../../bots/hosts/paired-bot-rosters'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import type { CatalogBotGroupRef } from './runtime-window-ownership-bot-catalog'

/** Reads every host's repositories now; a repository unknown on the claim's host takes this machine's name for its id. */
export function readRepoNames(
  store: RuntimeStore | null
): (hostId: ExecutionHostId, repoId: string) => string | null {
  const repoNameByHostAndId = new Map<string, string>()
  const repoNameById = new Map<string, string>()
  for (const repo of store?.getRepos() ?? []) {
    const name = repo.displayName?.trim() || path.basename(repo.path) || repo.id
    repoNameByHostAndId.set(`${getRepoExecutionHostId(repo)}|${repo.id}`, name)
    if (!repoNameById.has(repo.id)) {
      repoNameById.set(repo.id, name)
    }
  }
  const pairedCatalogs =
    store?.parts.hostRepoCatalogSnapshots?.getHostRepoCatalogSnapshots?.() ?? {}
  for (const [environmentId, saved] of Object.entries(pairedCatalogs)) {
    const hostId = toRuntimeExecutionHostId(environmentId)
    for (const repo of hostRepoCatalogSnapshotFromRepoList(saved)?.repos ?? []) {
      const name = repo.displayName.trim() || path.basename(repo.path) || repo.id
      repoNameByHostAndId.set(`${hostId}|${repo.id}`, name)
    }
  }

  return (hostId, repoId) =>
    repoNameByHostAndId.get(`${hostId}|${repoId}`) ?? repoNameById.get(repoId) ?? null
}

/** Reads SSH and paired server labels now; this machine has no label. */
export function readHostLabels({
  store,
  pairedServerRows,
  getRuntimeEnvironmentName
}: {
  readonly store: RuntimeStore | null
  readonly pairedServerRows: PairedServerRowsProducer | null
  readonly getRuntimeEnvironmentName?: (environmentId: string) => string | undefined
}): (hostId: ExecutionHostId) => string | null {
  const sshLabelByTargetId = new Map<string, string>()
  for (const target of store?.getSshTargets?.() ?? []) {
    const label = target.label?.trim() || target.host || target.id
    sshLabelByTargetId.set(target.id, label)
  }

  const pairedLabelByHostId = new Map<string, string>()
  for (const server of pairedServerRows?.peekSnapshot()?.servers ?? []) {
    const label = server.host?.label?.trim()
    if (label) {
      pairedLabelByHostId.set(server.hostId, label)
    }
  }

  return (hostId) => {
    if (hostId === LOCAL_EXECUTION_HOST_ID) {
      return null
    }
    const parsed = parseExecutionHostId(hostId)
    if (parsed?.kind === 'ssh') {
      return sshLabelByTargetId.get(parsed.targetId) ?? parsed.targetId
    }
    const pairedLabel = pairedLabelByHostId.get(hostId)
    if (pairedLabel) {
      return pairedLabel
    }
    if (parsed?.kind !== 'runtime') {
      return null
    }
    return (
      getHostSettingOverride(store?.getSettings(), hostId, 'displayLabel') ??
      (getRuntimeEnvironmentName?.(parsed.environmentId)?.trim() || parsed.environmentId)
    )
  }
}

/** Finds a listed workspace; the rows are collected once, and only when a claim needs one. */
export function listedRowReader(
  collectRows: () => readonly Worktree[]
): (identity: WorkspaceIdentity) => Worktree | undefined {
  let rowsByIdentity: Map<WorkspaceIdentity, Worktree> | null = null
  return (identity) => {
    if (!rowsByIdentity) {
      rowsByIdentity = new Map<WorkspaceIdentity, Worktree>()
      for (const candidate of collectRows()) {
        const hostId = normalizeExecutionHostId(candidate.hostId) ?? LOCAL_EXECUTION_HOST_ID
        const id = workspaceIdentityOf(hostId, candidate.id)
        if (!rowsByIdentity.has(id)) {
          rowsByIdentity.set(id, candidate)
        }
      }
    }
    return rowsByIdentity.get(identity)
  }
}

/** Names a bot of this machine or of a paired server; null for one neither lists. */
export function botNameReader({
  store,
  pairedBotRosters,
  getLocalBotGroups
}: {
  readonly store: RuntimeStore | null
  readonly pairedBotRosters?: readonly CachedPairedBotRoster[]
  readonly getLocalBotGroups?: () => readonly CatalogBotGroupRef[]
}): (claim: BotWindowClaim) => string | null {
  let cachedLocalBotGroups: readonly CatalogBotGroupRef[] | null = null
  const readLocalBotGroups = (): readonly CatalogBotGroupRef[] => {
    if (cachedLocalBotGroups === null) {
      cachedLocalBotGroups = getLocalBotGroups?.() ?? []
    }
    return cachedLocalBotGroups
  }

  const localBotName = (claim: BotWindowClaim): string | null => {
    const namedBot =
      findClaimedBot(store?.getBots() ?? [], claim)?.name?.trim() ||
      findClaimedBot(readLocalBotGroups(), claim)?.name?.trim()
    if (namedBot) {
      return namedBot
    }
    const home = parseWorkspaceKey(claim.homeWorkspaceKey)
    return home?.type === 'folder'
      ? store?.getFolderWorkspace(home.folderWorkspaceId)?.name?.trim() || null
      : null
  }

  const pairedBotName = (claim: BotWindowClaim): string | null => {
    const host = parseExecutionHostId(claim.hostId)
    if (host?.kind !== 'runtime') {
      return null
    }
    const roster = pairedBotRosters?.find((entry) => entry.environmentId === host.environmentId)
    return roster?.bots.find((entry) => entry.id === claim.botId)?.name?.trim() || null
  }

  return (claim) =>
    claim.hostId === LOCAL_EXECUTION_HOST_ID ? localBotName(claim) : pairedBotName(claim)
}

/** A bot is matched by its id first, then by its home workspace. */
function findClaimedBot<T extends { readonly id: string; readonly folderWorkspaceId: string }>(
  bots: readonly T[],
  claim: BotWindowClaim
): T | undefined {
  return (
    bots.find((bot) => bot.id === claim.botId) ??
    bots.find((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === claim.homeWorkspaceKey)
  )
}
