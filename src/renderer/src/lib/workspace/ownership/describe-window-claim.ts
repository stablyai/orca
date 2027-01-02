import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import type { AppState } from '@/store/types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import {
  formatQualifiedWindowClaimLabel,
  formatWorkspaceWindowClaimLabel
} from '#shared/window-ownership/window-claim-title-format'
import type { WindowClaim } from '#shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getWorktreePathBasenameFromId, splitWorktreeIdForFilesystem } from '#shared/worktree/id'

type ClaimDescriberState = Pick<
  AppState,
  | 'repos'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'settings'
  | 'sshTargetLabels'
  | 'runtimeEnvironments'
  | 'getKnownWorktreeById'
>

type BotClaim = Extract<WindowClaim, { kind: 'bot' }>

function basenameOfPath(rawPath: string | undefined | null): string | null {
  if (!rawPath) {
    return null
  }
  const trimmed = rawPath.replace(/[\\/]+$/, '')
  const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  const base = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed
  return base || null
}

function resolveHostLabel(hostId: ExecutionHostId, state: ClaimDescriberState): string | null {
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const override = getHostDisplayLabelOverrides(state.settings).get(hostId)
  if (override) {
    return override
  }
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'ssh') {
    return state.sshTargetLabels.get(parsed.targetId)?.trim() || parsed.targetId
  }
  if (parsed?.kind === 'runtime') {
    const env = state.runtimeEnvironments.find((entry) => entry.id === parsed.environmentId)
    return env?.name?.trim() || parsed.environmentId
  }
  return hostId
}

function resolveRepoName(
  hostId: ExecutionHostId,
  repoId: string,
  state: ClaimDescriberState
): string | null {
  const matched =
    state.repos.find(
      (candidate) => candidate.id === repoId && getRepoExecutionHostId(candidate) === hostId
    ) ?? state.repos.find((candidate) => candidate.id === repoId)
  if (!matched) {
    return null
  }
  return matched.displayName?.trim() || basenameOfPath(matched.path) || matched.id
}

function findFolderOnHost(
  hostId: ExecutionHostId,
  folderWorkspaceId: string,
  state: ClaimDescriberState
): FolderWorkspace | undefined {
  return selectFolderWorkspaces(state).find(
    (candidate) =>
      candidate.id === folderWorkspaceId &&
      getFolderWorkspaceHostId(candidate, state.projectGroups) === hostId
  )
}

function findByIdOrHome<T extends { id: string; folderWorkspaceId: string }>(
  entries: readonly T[],
  claim: BotClaim
): T | undefined {
  return (
    entries.find((entry) => entry.id === claim.botId) ??
    entries.find((entry) => folderWorkspaceKey(entry.folderWorkspaceId) === claim.homeWorkspaceKey)
  )
}

/** The bot's own name, else its group's, else its home folder's. */
function resolveBotName(claim: BotClaim, state: ClaimDescriberState): string | null {
  const botName = findByIdOrHome(readHostBots(claim.hostId), claim)?.name?.trim()
  if (botName) {
    return botName
  }
  const groupName = findByIdOrHome(readBotGroupsOnHost(claim.hostId) ?? [], claim)?.name?.trim()
  if (groupName) {
    return groupName
  }
  const home = parseWorkspaceKey(claim.homeWorkspaceKey)
  return home?.type === 'folder'
    ? findFolderOnHost(claim.hostId, home.folderWorkspaceId, state)?.name?.trim() || null
    : null
}

function describeWorktreeClaim(
  hostId: ExecutionHostId,
  workspaceKey: string,
  hostLabel: string | null,
  state: ClaimDescriberState
): string | null {
  const worktree = state.getKnownWorktreeById(workspaceKey, hostId)
  const workspaceLabel =
    worktree?.displayName?.trim() ||
    worktree?.branch?.replace(/^refs\/heads\//, '') ||
    basenameOfPath(worktree?.path) ||
    getWorktreePathBasenameFromId(workspaceKey) ||
    null
  if (!workspaceLabel) {
    return null
  }
  const repoId = worktree?.repoId ?? splitWorktreeIdForFilesystem(workspaceKey)?.repoId
  const repoName = repoId ? resolveRepoName(hostId, repoId, state) : null
  return formatWorkspaceWindowClaimLabel({ workspaceLabel, repoName, hostLabel })
}

/** Shared renderer claim describer matching main's `window-claim-title.ts` (`repo · branch`, host qualifiers). */
export function describeRendererWindowClaim(
  claim: WindowClaim,
  state: ClaimDescriberState,
  t: Translate = translate
): string | null {
  const hostLabel = resolveHostLabel(claim.hostId, state)
  const qualified = (name: string | null): string | null =>
    name ? formatQualifiedWindowClaimLabel(name, hostLabel) : null

  if (claim.kind === 'project') {
    return qualified(resolveRepoName(claim.hostId, claim.repoId, state))
  }
  if (claim.kind === 'bot') {
    return qualified(resolveBotName(claim, state))
  }
  if (claim.kind !== 'workspace' && claim.kind !== 'group') {
    return null
  }
  const { hostId, workspaceKey } = claim
  if (workspaceKey === FLOATING_TERMINAL_WORKTREE_ID) {
    return t('sidebar.windowMenu.floatingTerminal', 'Floating Terminal')
  }
  const scope = parseWorkspaceKey(workspaceKey)
  const folder =
    scope?.type === 'folder' ? findFolderOnHost(hostId, scope.folderWorkspaceId, state) : null
  return folder
    ? qualified(folder.name?.trim() || basenameOfPath(folder.folderPath) || workspaceKey)
    : describeWorktreeClaim(hostId, workspaceKey, hostLabel, state)
}

export function formatRendererWindowClaimsOverflow(
  count: number,
  t: Translate = translate
): string {
  return t('sidebar.windowMenu.andMore', 'and {{count}} more', {
    count,
    defaultValue_one: 'and {{count}} more'
  })
}
