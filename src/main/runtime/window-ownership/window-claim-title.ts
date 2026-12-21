import path from 'node:path'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WindowClaim,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { getHostSettingOverride } from '../../../shared/execution-host/host-setting-overrides'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import {
  getWorktreePathBasenameFromId,
  splitWorktreeIdForFilesystem
} from '../../../shared/worktree/id'
import type { Worktree } from '../../../shared/worktree/types'
import type { CachedPairedBotRoster } from '../../bots/paired-bot-rosters'
import type { CatalogBotGroupRef } from './runtime-window-ownership-bot-catalog'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'

export type DescribeWindowClaimTitleOptions = {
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
    // Same order as the renderer's host label: user rename, saved environment name, raw ID.
    return (
      getHostSettingOverride(store?.getSettings(), hostId, 'displayLabel') ??
      (getRuntimeEnvironmentName?.(parsed.environmentId)?.trim() || parsed.environmentId)
    )
  }

  const withHostLabel = (title: string, hostId: ExecutionHostId): string => {
    const hostLabel = resolveHostLabel(hostId)
    return hostLabel ? `${title} (${hostLabel})` : title
  }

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

  return claims.map((claim) => {
    if (claim.kind === 'project') {
      const repoName = resolveRepoName(claim.hostId, claim.repoId) ?? claim.repoId
      return withHostLabel(repoName, claim.hostId)
    }

    if (claim.kind === 'bot') {
      let botName: string | null = null
      if (claim.hostId === LOCAL_EXECUTION_HOST_ID) {
        const bots = store?.getBots?.() ?? []
        const matched =
          bots.find((entry) => entry.id === claim.botId) ??
          bots.find(
            (entry) => folderWorkspaceKey(entry.folderWorkspaceId) === claim.homeWorkspaceKey
          )
        botName = matched?.name?.trim() || null
        if (!botName && getLocalBotGroups) {
          const localBotGroups = readLocalBotGroups()
          const matchedGroup =
            localBotGroups.find((entry) => entry.id === claim.botId) ??
            localBotGroups.find(
              (entry) => folderWorkspaceKey(entry.folderWorkspaceId) === claim.homeWorkspaceKey
            )
          botName = matchedGroup?.name?.trim() || null
        }
      } else {
        const parsedHost = parseExecutionHostId(claim.hostId)
        if (parsedHost?.kind === 'runtime') {
          const roster = pairedBotRosters?.find(
            (entry) => entry.environmentId === parsedHost.environmentId
          )
          const matched = roster?.bots.find((entry) => entry.id === claim.botId)
          botName = matched?.name?.trim() || null
        }
      }
      if (!botName) {
        const parsedScope = parseWorkspaceKey(claim.homeWorkspaceKey)
        if (claim.hostId === LOCAL_EXECUTION_HOST_ID && parsedScope?.type === 'folder') {
          const folder = store?.getFolderWorkspace?.(parsedScope.folderWorkspaceId)
          botName = folder?.name?.trim() || null
        }
      }
      if (!botName) {
        const row = getRowByIdentity(workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey))
        botName = row?.displayName?.trim() || null
      }
      return withHostLabel(botName || claim.botId, claim.hostId)
    }

    // A tab window is named after its workspace until it reports an active tab.
    if (claim.kind === 'workspace' || claim.kind === 'group') {
      if (claim.workspaceKey === FLOATING_TERMINAL_WORKTREE_ID) {
        return floatingLabel
      }
      const parsedScope = parseWorkspaceKey(claim.workspaceKey)
      if (parsedScope?.type === 'folder') {
        const folder = store?.getFolderWorkspace?.(parsedScope.folderWorkspaceId)
        if (folder) {
          return withHostLabel(
            folder.name?.trim() || path.basename(folder.folderPath) || claim.workspaceKey,
            claim.hostId
          )
        }
      }
      const row = getRowByIdentity(workspaceIdentityOf(claim.hostId, claim.workspaceKey))
      let workspaceLabel: string
      let repoId: string | undefined
      if (row) {
        const branchLabel = row.branch ? row.branch.replace(/^refs\/heads\//, '') : ''
        workspaceLabel =
          row.displayName?.trim() || branchLabel || path.basename(row.path) || claim.workspaceKey
        repoId = row.repoId
      } else {
        const meta = store?.getWorktreeMetaForHost?.(claim.workspaceKey, claim.hostId)
        workspaceLabel =
          meta?.displayName?.trim() ||
          getWorktreePathBasenameFromId(claim.workspaceKey) ||
          claim.workspaceKey
        repoId = splitWorktreeIdForFilesystem(claim.workspaceKey)?.repoId
      }
      const repoName = repoId ? resolveRepoName(claim.hostId, repoId) : null
      const baseTitle =
        repoName && repoName !== workspaceLabel ? `${repoName} · ${workspaceLabel}` : workspaceLabel
      return withHostLabel(baseTitle, claim.hostId)
    }

    return null
  })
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
