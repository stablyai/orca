import type { Repo } from '../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import { hydrateRepoDisplayName } from '#shared/repository/repo-display-name'
import { getDefaultRepoHookSettings } from '../../../shared/workspace-setup/repo-hook-settings-defaults'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { sanitizeRepoIcon } from '../../../shared/repository/appearance/repo-icon'
import { normalizeGhAccountBinding } from '../../../shared/github/accounts/account-binding'
import { normalizeJiraProjectReference } from '../../../shared/jira/jira-project-reference'
import { normalizeRepoSourceControlAiOverrides } from '../../../shared/source-control/ai/settings/source-control-ai-repo-settings'
import { normalizeOrcadRetainedMarker } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-retained-marker'
import { normalizeRepoWorkspaceCleanupPolicy } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { sanitizeAgentWorkspaceTrustDecision } from '../../../shared/agent-launch/permissions/agent-workspace-trust-decision'
import { normalizeRewindCheckpointsRepoOverride } from '#shared/native-chat/settings/native-chat-rewind-checkpoints'
import {
  sanitizeForkSyncMode,
  sanitizeGitRemoteIdentity,
  sanitizeRepoProjectHostSetupMethod
} from './repo-sanitization'
import { sanitizeRepoUpstream } from '#shared/repository/repo-row-normalization'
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
    rewindCheckpoints: rawRewindCheckpoints,
    ghAccount: rawGhAccount,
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
  const rewindCheckpoints = normalizeRewindCheckpointsRepoOverride(rawRewindCheckpoints)
  const ghAccount = normalizeGhAccountBinding(rawGhAccount)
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
    ...(rewindCheckpoints !== undefined ? { rewindCheckpoints } : {}),
    ...(ghAccount ? { ghAccount } : {}),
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
