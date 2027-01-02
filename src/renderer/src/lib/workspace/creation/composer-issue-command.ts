import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import { doesGitHubLinkedIssueMatchRepo } from '#shared/github/repositories/github-linked-issue-repo-match'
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

export function doesGitHubLinkedIssueMatchTargetRepo(args: {
  linkedWorkItem: Pick<LinkedWorkItemSummary, 'url' | 'repoId'> | null | undefined
  taskSourceContext?: Pick<TaskSourceContext, 'provider' | 'repoId'> | null
  selectedRepo: Pick<Repo, 'id' | 'gitRemoteIdentity' | 'upstream'> | null | undefined
  selectedRepoSlug?: GitHubRepositoryIdentity | null
}): boolean {
  return doesGitHubLinkedIssueMatchRepo(args)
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
