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
import {
  formatQualifiedWindowClaimLabel,
  formatWorkspaceWindowClaimLabel
} from '#shared/window-ownership/window-claim-title-format'
import {
  workspaceIdentityOf,
  type BotWindowClaim,
  type GroupWindowClaim,
  type WindowClaim,
  type WorkspaceIdentity,
  type WorkspaceWindowClaim
} from '#shared/window-ownership/window-claims'
import { getHostSettingOverride } from '#shared/execution-host/host-setting-overrides'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getWorktreePathBasenameFromId, splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import type { Worktree } from '#shared/worktree/types'
import type { CachedPairedBotRoster } from '../../bots/hosts/paired-bot-rosters'
import type { CatalogBotGroupRef } from './runtime-window-ownership-bot-catalog'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'

type DescribeWindowClaimTitleOptions = {
  readonly floatingTerminalLabel?: string
}

export function describeWindowClaimTitles(params: {
  readonly claims: readonly WindowClaim[]
  readonly store: RuntimeStore | null
  readonly pairedServerRows: PairedServerRowsProducer | null
  readonly getRuntimeEnvironmentName?: (environmentId: string) => string | undefined
  readonly pairedBotRosters?: readonly CachedPairedBotRoster[]
  readonly getLocalBotGroups?: () => readonly CatalogBotGroupRef[]
  readonly collectRows: () => readonly Worktree[]
  readonly options?: DescribeWindowClaimTitleOptions
}): readonly (string | null)[] {
  const {
    claims,
    store,
    pairedServerRows,
    getRuntimeEnvironmentName,
    pairedBotRosters,
    getLocalBotGroups,
    collectRows,
    options
  } = params
  if (claims.length === 0) {
    return []
  }

  const floatingLabel = options?.floatingTerminalLabel?.trim() || 'Floating Terminal'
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

  const resolveHostLabel = (hostId: ExecutionHostId): string | null => {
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

  const withHostLabel = (title: string, hostId: ExecutionHostId): string =>
    formatQualifiedWindowClaimLabel(title, resolveHostLabel(hostId))

  const resolveRepoName = (hostId: ExecutionHostId, repoId: string): string | null =>
    repoNameByHostAndId.get(`${hostId}|${repoId}`) ?? repoNameById.get(repoId) ?? null

  let rowsByIdentity: Map<WorkspaceIdentity, Worktree> | null = null
  const getRowByIdentity = (identity: WorkspaceIdentity): Worktree | undefined => {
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

  const botTitle = (claim: BotWindowClaim): string => {
    const botName =
      (claim.hostId === LOCAL_EXECUTION_HOST_ID ? localBotName(claim) : pairedBotName(claim)) ||
      getRowByIdentity(
        workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)
      )?.displayName?.trim()
    return withHostLabel(botName || claim.botId, claim.hostId)
  }

  const workspaceTitle = ({
    hostId,
    workspaceKey
  }: WorkspaceWindowClaim | GroupWindowClaim): string => {
    if (workspaceKey === FLOATING_TERMINAL_WORKTREE_ID) {
      return floatingLabel
    }
    const scope = parseWorkspaceKey(workspaceKey)
    const folder =
      scope?.type === 'folder' ? store?.getFolderWorkspace(scope.folderWorkspaceId) : undefined
    if (folder) {
      return withHostLabel(
        folder.name?.trim() || path.basename(folder.folderPath) || workspaceKey,
        hostId
      )
    }
    const row = getRowByIdentity(workspaceIdentityOf(hostId, workspaceKey))
    const workspaceLabel = row
      ? listedWorkspaceLabel(row)
      : store?.getWorktreeMetaForHost(workspaceKey, hostId)?.displayName?.trim() ||
        getWorktreePathBasenameFromId(workspaceKey)
    const repoId = row ? row.repoId : splitWorktreeIdForFilesystem(workspaceKey)?.repoId
    return formatWorkspaceWindowClaimLabel({
      workspaceLabel: workspaceLabel || workspaceKey,
      repoName: repoId ? resolveRepoName(hostId, repoId) : null,
      hostLabel: resolveHostLabel(hostId)
    })
  }

  return claims.map((claim) => {
    if (claim.kind === 'project') {
      return withHostLabel(
        resolveRepoName(claim.hostId, claim.repoId) ?? claim.repoId,
        claim.hostId
      )
    }
    if (claim.kind === 'bot') {
      return botTitle(claim)
    }
    // A tab window is named after its workspace until it reports an active tab.
    if (claim.kind === 'workspace' || claim.kind === 'group') {
      return workspaceTitle(claim)
    }
    return null
  })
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

function listedWorkspaceLabel(row: Worktree): string {
  const branchLabel = row.branch ? row.branch.replace(/^refs\/heads\//, '') : ''
  return row.displayName?.trim() || branchLabel || path.basename(row.path)
}

export function describeWindowClaimTitle(params: {
  readonly claim: WindowClaim
  readonly store: RuntimeStore | null
  readonly pairedServerRows: PairedServerRowsProducer | null
  readonly getRuntimeEnvironmentName?: (environmentId: string) => string | undefined
  readonly pairedBotRosters?: readonly CachedPairedBotRoster[]
  readonly getLocalBotGroups?: () => readonly CatalogBotGroupRef[]
  readonly collectRows: () => readonly Worktree[]
  readonly options?: DescribeWindowClaimTitleOptions
}): string | null {
  return (
    describeWindowClaimTitles({
      claims: [params.claim],
      store: params.store,
      pairedServerRows: params.pairedServerRows,
      getRuntimeEnvironmentName: params.getRuntimeEnvironmentName,
      pairedBotRosters: params.pairedBotRosters,
      getLocalBotGroups: params.getLocalBotGroups,
      collectRows: params.collectRows,
      options: params.options
    })[0] ?? null
  )
}
