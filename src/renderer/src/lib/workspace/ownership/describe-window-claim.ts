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
} from '../../../../../shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import {
  formatQualifiedWindowClaimLabel,
  formatWorkspaceWindowClaimLabel
} from '../../../../../shared/window-ownership/window-claim-title-format'
import type { WindowClaim } from '../../../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import {
  getWorktreePathBasenameFromId,
  splitWorktreeIdForFilesystem
} from '../../../../../shared/worktree/id'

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
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'ssh') {
    return state.sshTargetLabels.get(parsed.targetId)?.trim() || parsed.targetId
  }
  if (parsed?.kind === 'runtime') {
    const override = getHostDisplayLabelOverrides(state.settings).get(hostId)
    if (override) {
      return override
    }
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

/** Shared renderer claim describer matching main's `window-claim-title.ts` (`repo · branch`, host qualifiers). */
export function describeRendererWindowClaim(
  claim: WindowClaim,
  state: ClaimDescriberState,
  t: Translate = translate
): string | null {
  const hostLabel = resolveHostLabel(claim.hostId, state)

  if (claim.kind === 'project') {
    const repoName = resolveRepoName(claim.hostId, claim.repoId, state)
    return repoName ? formatQualifiedWindowClaimLabel(repoName, hostLabel) : null
  }

  if (claim.kind === 'bot') {
    const bots = readHostBots(claim.hostId)
    const matchedBot =
      bots.find((candidate) => candidate.id === claim.botId) ??
      bots.find(
        (candidate) => folderWorkspaceKey(candidate.folderWorkspaceId) === claim.homeWorkspaceKey
      )
    let name = matchedBot?.name?.trim() || null
    if (!name) {
      const groups = readBotGroupsOnHost(claim.hostId) ?? []
      const matchedGroup =
        groups.find((candidate) => candidate.id === claim.botId) ??
        groups.find(
          (candidate) => folderWorkspaceKey(candidate.folderWorkspaceId) === claim.homeWorkspaceKey
        )
      name = matchedGroup?.name?.trim() || null
    }
    if (!name) {
      const parsedScope = parseWorkspaceKey(claim.homeWorkspaceKey)
      if (parsedScope?.type === 'folder') {
        const folder = selectFolderWorkspaces(state).find(
          (candidate) =>
            candidate.id === parsedScope.folderWorkspaceId &&
            getFolderWorkspaceHostId(candidate, state.projectGroups) === claim.hostId
        )
        name = folder?.name?.trim() || null
      }
    }
    return name ? formatQualifiedWindowClaimLabel(name, hostLabel) : null
  }

  if (claim.kind === 'workspace' || claim.kind === 'group') {
    if (claim.workspaceKey === FLOATING_TERMINAL_WORKTREE_ID) {
      return t('sidebar.windowMenu.floatingTerminal', 'Floating Terminal')
    }
    const parsedScope = parseWorkspaceKey(claim.workspaceKey)
    if (parsedScope?.type === 'folder') {
      const folder = selectFolderWorkspaces(state).find(
        (candidate) =>
          candidate.id === parsedScope.folderWorkspaceId &&
          getFolderWorkspaceHostId(candidate, state.projectGroups) === claim.hostId
      )
      if (folder) {
        const label = folder.name?.trim() || basenameOfPath(folder.folderPath) || claim.workspaceKey
        return formatQualifiedWindowClaimLabel(label, hostLabel)
      }
    }
    const worktree = state.getKnownWorktreeById(claim.workspaceKey, claim.hostId)
    const branchLabel = worktree?.branch ? worktree.branch.replace(/^refs\/heads\//, '') : ''
    const workspaceLabel =
      worktree?.displayName?.trim() ||
      branchLabel ||
      basenameOfPath(worktree?.path) ||
      getWorktreePathBasenameFromId(claim.workspaceKey) ||
      null
    if (!workspaceLabel) {
      return null
    }
    const repoId = worktree?.repoId ?? splitWorktreeIdForFilesystem(claim.workspaceKey)?.repoId
    const repoName = repoId ? resolveRepoName(claim.hostId, repoId, state) : null
    return formatWorkspaceWindowClaimLabel({ workspaceLabel, repoName, hostLabel })
  }

  return null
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
