import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import { parseGitHubIssueOrPRLink } from '#shared/github/repositories/links'
import {
  githubRepoIdentityKey,
  repoUpstreamIdentityKey
} from '#shared/github/repositories/repository-identity-key'
import {
  isSameCloneRemote,
  matchGitRemoteKeyParts,
  normalizeGitRemoteUrl,
  splitGitRemoteKey
} from '#shared/git/remotes/git-remote-identity'
import {
  isUnresolvedSshHostAlias,
  normalizeForgeWebHost
} from '#shared/git/remotes/git-remote-host-alias'
import type { Repo } from '#shared/repository/repo-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { WorkspaceLinkedItem as FolderWorkspaceLinkedTask } from '#shared/worktree/types'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import {
  canUseIssueCommandForLinkedItemProvider,
  renderIssueCommandTemplate,
  type LinkedWorkItemSummary
} from '@/lib/workspace/creation/new-workspace'

const BARE_ISSUE_PLACEHOLDER_RE = /\{\{issue\}\}/

type ComposerIssueCommandInput = {
  enabled: boolean
  provider: FolderWorkspaceLinkedTask['provider'] | null
  issueNumber: number | null
  template: string
  artifactUrl: string | null
  issueNumberMatchesTargetRepo?: boolean
}

type ComposerIssueCommandResolution =
  | { status: 'run'; issueCommand: NonNullable<WorktreeCreationRequest['issueCommand']> }
  | { status: 'skipped-cross-repo-issue-number' }
  | { status: 'none' }

export function issueCommandTemplateUsesBareIssueNumber(template: string): boolean {
  return BARE_ISSUE_PLACEHOLDER_RE.test(template)
}

function doesGitRemoteIdentityMatchGitHubSlug(
  selectedRepo: Pick<Repo, 'gitRemoteIdentity' | 'upstream'>,
  slug: GitHubRepositoryIdentity
): boolean | 'unknown' {
  const remote = selectedRepo.gitRemoteIdentity
  if (!remote) {
    return 'unknown'
  }
  const host = slug.host?.trim() || 'github.com'
  const issueRepoUrl = `https://${host}/${slug.owner}/${slug.repo}`
  if (
    isSameCloneRemote(issueRepoUrl, remote.remoteUrl) ||
    normalizeGitRemoteUrl(issueRepoUrl)?.toLowerCase() === remote.canonicalKey.toLowerCase()
  ) {
    return true
  }
  const itemKey = githubRepoIdentityKey(slug)
  const remoteParts = splitGitRemoteKey(remote.canonicalKey, normalizeForgeWebHost)
  if (selectedRepo.upstream?.owner && selectedRepo.upstream?.repo) {
    const originHost =
      remoteParts && !isUnresolvedSshHostAlias(remoteParts.host) ? remoteParts.host : undefined
    if (selectedRepo.upstream.host || originHost) {
      const upstreamKey = githubRepoIdentityKey({
        ...selectedRepo.upstream,
        host: selectedRepo.upstream.host ?? originHost
      })
      if (itemKey === upstreamKey) {
        return true
      }
    }
  }
  const issueParts = splitGitRemoteKey(`${host}/${slug.owner}/${slug.repo}`, normalizeForgeWebHost)
  return issueParts && remoteParts ? matchGitRemoteKeyParts(remoteParts, issueParts) : 'unknown'
}

export function doesGitHubLinkedIssueMatchTargetRepo(args: {
  linkedWorkItem: Pick<LinkedWorkItemSummary, 'url' | 'repoId'> | null | undefined
  taskSourceContext?: Pick<TaskSourceContext, 'provider' | 'repoId'> | null
  selectedRepo: Pick<Repo, 'id' | 'gitRemoteIdentity' | 'upstream'> | null | undefined
  selectedRepoSlug?: GitHubRepositoryIdentity | null
}): boolean {
  const { linkedWorkItem, taskSourceContext, selectedRepo, selectedRepoSlug } = args
  if (!selectedRepo) {
    return false
  }
  const itemLink = linkedWorkItem?.url ? parseGitHubIssueOrPRLink(linkedWorkItem.url) : null
  if (itemLink) {
    if (selectedRepoSlug) {
      const itemKey = githubRepoIdentityKey(itemLink.slug)
      const selectedKey = githubRepoIdentityKey(selectedRepoSlug)
      if (itemKey === selectedKey) {
        return true
      }
      const upstreamKey = repoUpstreamIdentityKey(selectedRepo, selectedKey)
      return upstreamKey !== null && itemKey === upstreamKey
    }
    const remoteMatch = doesGitRemoteIdentityMatchGitHubSlug(selectedRepo, itemLink.slug)
    if (remoteMatch !== 'unknown') {
      return remoteMatch
    }
  }
  if (linkedWorkItem?.repoId) {
    return linkedWorkItem.repoId === selectedRepo.id
  }
  if (taskSourceContext?.provider === 'github' && taskSourceContext.repoId) {
    return taskSourceContext.repoId === selectedRepo.id
  }
  return false
}

function shouldPrepareComposerIssueCommand(input: ComposerIssueCommandInput): boolean {
  return (
    input.enabled &&
    canUseIssueCommandForLinkedItemProvider(input.provider) &&
    input.issueNumber !== null &&
    input.template.trim().length > 0
  )
}

export function resolveTrustedComposerIssueCommand(
  input: ComposerIssueCommandInput & { trustDecision: 'run' | 'skip' }
): ComposerIssueCommandResolution {
  if (!shouldPrepareComposerIssueCommand(input)) {
    return { status: 'none' }
  }
  const trimmedTemplate = input.template.trim()
  if (
    input.issueNumberMatchesTargetRepo === false &&
    issueCommandTemplateUsesBareIssueNumber(trimmedTemplate)
  ) {
    return { status: 'skipped-cross-repo-issue-number' }
  }
  if (input.trustDecision !== 'run') {
    return { status: 'none' }
  }
  return {
    status: 'run',
    issueCommand: {
      command: renderIssueCommandTemplate(trimmedTemplate, {
        issueNumber: input.issueNumberMatchesTargetRepo === false ? null : input.issueNumber,
        artifactUrl: input.artifactUrl
      })
    }
  }
}
