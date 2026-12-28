import type { Repo } from '../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { getDefaultRepoHookSettings } from '../../../shared/workspace-setup/repo-hook-settings-defaults'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { sanitizeRepoIcon } from '../../../shared/repository/appearance/repo-icon'
import { normalizeGhAccountBinding } from '../../../shared/github/accounts/account-binding'
import { normalizeRepoAgentAccounts } from '#shared/claude/project-claude-account-preference'
import { normalizeJiraProjectReference } from '../../../shared/jira/jira-project-reference'
import { normalizeRepoSourceControlAiOverrides } from '../../../shared/source-control/ai/settings/source-control-ai-repo-settings'
import { normalizeOrcadRetainedMarker } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-retained-marker'
import { normalizeRepoWorkspaceCleanupPolicy } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { sanitizeAgentWorkspaceTrustDecision } from '../../../shared/agent-launch/permissions/agent-workspace-trust-decision'
import {
  sanitizeForkSyncMode,
  sanitizeGitRemoteIdentity,
  sanitizeRepoProjectHostSetupMethod,
  sanitizeRepoUpstream
} from './repo-sanitization'
import {
  normalizeCustomWorktreeVisibilitySources,
  normalizeWorktreeVisibilitySourcePreferences
} from '../../../shared/worktree/visibility/visibility-sources'

/** Same paths on different hosts can have different git usernames and branch prefixes. */
export function repoGitUsernameCacheKey(
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>
): string {
  return `${getRepoExecutionHostId(repo)}\u0000${repo.path}`
}

// Some saved projects lack a name. Settings search and sidebar initials require a string.
function hydrateRepoDisplayName(repo: Repo): string {
  if (typeof repo.displayName === 'string') {
    return repo.displayName
  }
  const basename = typeof repo.path === 'string' ? getRuntimePathBasename(repo.path) : ''
  return basename || (typeof repo.id === 'string' ? repo.id : '')
}

export function hydrateRepo(repo: Repo, gitUsernameCache: ReadonlyMap<string, string>): Repo {
  const {
    folderUpgradeGitRootPath,
    repoIcon: rawRepoIcon,
    upstream: rawUpstream,
    gitRemoteIdentity: rawGitRemoteIdentity,
    sourceControlAi: rawSourceControlAi,
    workspaceCleanupPolicy: rawWorkspaceCleanupPolicy,
    projectHostSetupMethod: rawProjectHostSetupMethod,
    forkSyncMode: rawForkSyncMode,
    agentWorkspaceTrust: rawAgentWorkspaceTrust,
    ghAccount: rawGhAccount,
    agentAccounts: rawAgentAccounts,
    defaultJiraProject: rawDefaultJiraProject,
    customWorktreeVisibilitySources: rawCustomWorktreeVisibilitySources,
    worktreeVisibilitySourcePreferences: rawWorktreeVisibilitySourcePreferences,
    orcadRetained: rawOrcadRetained,
    ...repoWithoutIcon
  } = repo
  const repoIcon = sanitizeRepoIcon(rawRepoIcon)
  const upstream = sanitizeRepoUpstream(rawUpstream)
  const gitRemoteIdentity = sanitizeGitRemoteIdentity(rawGitRemoteIdentity)
  const sourceControlAi = normalizeRepoSourceControlAiOverrides(rawSourceControlAi)
  const workspaceCleanupPolicy = normalizeRepoWorkspaceCleanupPolicy(rawWorkspaceCleanupPolicy)
  const projectHostSetupMethod = sanitizeRepoProjectHostSetupMethod(rawProjectHostSetupMethod)
  const forkSyncMode = sanitizeForkSyncMode(rawForkSyncMode)
  const agentWorkspaceTrust = sanitizeAgentWorkspaceTrustDecision(rawAgentWorkspaceTrust)
  const ghAccount = normalizeGhAccountBinding(rawGhAccount)
  const agentAccounts = normalizeRepoAgentAccounts(rawAgentAccounts)
  const defaultJiraProject = normalizeJiraProjectReference(rawDefaultJiraProject)
  const customWorktreeVisibilitySources = normalizeCustomWorktreeVisibilitySources(
    rawCustomWorktreeVisibilitySources
  )
  const worktreeVisibilitySourcePreferences = normalizeWorktreeVisibilitySourcePreferences(
    rawWorktreeVisibilitySourcePreferences
  )
  const orcadRetained = normalizeOrcadRetainedMarker(rawOrcadRetained)
  // Hydrate cached identity only; stuck git/gh probes froze Windows startup (#7225).
  const gitUsername = isFolderRepo(repo)
    ? ''
    : (gitUsernameCache.get(repoGitUsernameCacheKey(repo)) ?? repo.gitUsername ?? '')

  return {
    ...repoWithoutIcon,
    displayName: hydrateRepoDisplayName(repo),
    ...(typeof folderUpgradeGitRootPath === 'string' && folderUpgradeGitRootPath
      ? { folderUpgradeGitRootPath }
      : {}),
    ...(repoIcon !== undefined ? { repoIcon } : {}),
    ...(upstream !== undefined ? { upstream } : {}),
    ...(gitRemoteIdentity !== undefined ? { gitRemoteIdentity } : {}),
    ...(sourceControlAi !== undefined ? { sourceControlAi } : {}),
    ...(workspaceCleanupPolicy !== undefined ? { workspaceCleanupPolicy } : {}),
    ...(projectHostSetupMethod !== undefined ? { projectHostSetupMethod } : {}),
    ...(forkSyncMode !== undefined ? { forkSyncMode } : {}),
    ...(agentWorkspaceTrust !== undefined ? { agentWorkspaceTrust } : {}),
    ...(ghAccount ? { ghAccount } : {}),
    ...(agentAccounts ? { agentAccounts } : {}),
    ...(defaultJiraProject !== undefined ? { defaultJiraProject } : {}),
    ...(customWorktreeVisibilitySources !== undefined ? { customWorktreeVisibilitySources } : {}),
    ...(worktreeVisibilitySourcePreferences !== undefined
      ? { worktreeVisibilitySourcePreferences }
      : {}),
    ...(orcadRetained ? { orcadRetained } : {}),
    kind: isFolderRepo(repo) ? 'folder' : 'git',
    gitUsername,
    hookSettings: {
      ...getDefaultRepoHookSettings(),
      ...repo.hookSettings,
      scripts: {
        ...getDefaultRepoHookSettings().scripts,
        ...repo.hookSettings?.scripts
      }
    }
  }
}
