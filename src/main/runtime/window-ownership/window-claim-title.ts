import path from 'node:path'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  formatQualifiedWindowClaimLabel,
  formatWorkspaceWindowClaimLabel
} from '#shared/window-ownership/window-claim-title-format'
import {
  workspaceIdentityOf,
  type BotWindowClaim,
  type GroupWindowClaim,
  type WindowClaim,
  type WorkspaceWindowClaim
} from '#shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getWorktreePathBasenameFromId, splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import type { Worktree } from '#shared/worktree/types'
import type { CachedPairedBotRoster } from '../../bots/hosts/paired-bot-rosters'
import type { CatalogBotGroupRef } from './runtime-window-ownership-bot-catalog'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import {
  botNameReader,
  listedRowReader,
  readHostLabels,
  readRepoNames
} from './window-claim-name-readers'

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
  const resolveRepoName = readRepoNames(store)
  const resolveHostLabel = readHostLabels({ store, pairedServerRows, getRuntimeEnvironmentName })
  const getRowByIdentity = listedRowReader(collectRows)
  const resolveBotName = botNameReader({ store, pairedBotRosters, getLocalBotGroups })

  const withHostLabel = (title: string, hostId: ExecutionHostId): string =>
    formatQualifiedWindowClaimLabel(title, resolveHostLabel(hostId))

  const botTitle = (claim: BotWindowClaim): string => {
    const botName =
      resolveBotName(claim) ||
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
