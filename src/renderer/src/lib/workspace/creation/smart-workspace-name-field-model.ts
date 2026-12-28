import type { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import type React from 'react'
import type { useAppStore } from '@/store'
import type { parseGitHubIssueOrPRLink } from '../../../../../shared/github/repositories/links'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import type { ItsaplanIssue } from '#shared/itsaplan/itsaplan-types'
import type { JiraIssue, JiraSite } from '../../../../../shared/jira/jira-types'
import type { LinearIssue } from '../../../../../shared/linear/issue-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type {
  SmartNameMode,
  SmartWorkspaceSourceRow
} from '../../../../../shared/new-workspace/smart-workspace-source-results'

export type RepoOption = ReturnType<typeof useAppStore.getState>['repos'][number]

export type JiraIssueSelectOptions = {
  /** Linked in the background rather than by a row pick, so it must not undo the user's own input. */
  automatic?: boolean
}

export type SmartWorkspaceNameFieldProps = {
  repos: readonly RepoOption[]
  selectedRepo?: RepoOption | null
  repoId: string
  onRepoChange: (repoId: string) => void
  value: string
  onValueChange: (value: string) => void
  pendingEmojiShortcodes: PendingWorkspaceEmojiShortcodes
  onGitHubItemSelect: (item: GitHubWorkItem) => void
  /** Optional; when omitted, GitLab paste-URL detection is silently skipped. */
  onGitLabItemSelect?: (item: GitLabWorkItem) => void
  onBranchSelect: (refName: string, localBranchName: string) => void
  onLinearIssueSelect: (issue: LinearIssue) => void
  onJiraIssueSelect?: (
    issue: JiraIssue,
    sourceContext: TaskSourceContext,
    options?: JiraIssueSelectOptions
  ) => void
  onItsaplanIssueSelect?: (issue: ItsaplanIssue, sourceContext: TaskSourceContext) => void
  onOpenJiraSettings?: () => void
  selectedSource: SmartWorkspaceNameSelection | null
  onClearSelectedSource: () => void
  gitlabSourceContext?: TaskSourceContext | null
  linearSourceContext?: TaskSourceContext | null
  githubSourceContext?: TaskSourceContext | null
  jiraSourceContext?: TaskSourceContext | null
  inputRef?: React.RefObject<HTMLInputElement | null>
  inputId?: string
  onPlainEnter?: () => void
  disabled?: boolean
  disabledPlaceholder?: string
  /** The start page's one-line field: short hints and no source tabs. */
  startPage?: {
    /** The row the field is in; results open under all of it. */
    row: React.RefObject<HTMLElement | null>
    /** The picked source was cleared. */
    onCleared: () => void
  }
  /** A menu that only finds sources: it lists branches at once and never offers the typed text. */
  findsSources?: boolean
  /** Hides the other type, also while results of a broader search are still held. */
  githubItemType?: 'issue' | 'pr'
  textOnly?: boolean
  branchesEnabled?: boolean
  repoBackedSourcesDisabled?: boolean
  repoBackedSearchRepos?: readonly RepoOption[]
  allowCrossRepoProjectAdd?: boolean
  crossRepoSwitchTarget?: 'project' | 'task-source'
  onActiveSourceModeChange?: (mode: SmartNameMode) => void
}

export type SmartWorkspaceNameSelection = {
  kind:
    | 'github-pr'
    | 'github-issue'
    | 'gitlab-mr'
    | 'gitlab-issue'
    | 'branch'
    | 'linear'
    | 'jira'
    | 'itsaplan'
  label: string
  url?: string
}

export type RowEntry =
  | SmartWorkspaceSourceRow
  | { kind: 'jira-account'; value: string; site: JiraSite }

/** An explicit selectedRepo (even null) wins over the repo picked by id. */
export function resolveSelectedRepoOption(props: {
  selectedRepo?: RepoOption | null
  repos: readonly RepoOption[]
  repoId: string
}): RepoOption | null {
  return props.selectedRepo !== undefined
    ? props.selectedRepo
    : (props.repos.find((repo) => repo.id === props.repoId) ?? null)
}

export type RepoBackedSearchTarget = {
  repo: RepoOption
  githubSourceContext: TaskSourceContext | null
  gitlabSourceContext: TaskSourceContext | null
}

export type CrossRepoPrompt = {
  link: NonNullable<ReturnType<typeof parseGitHubIssueOrPRLink>>
  matchingRepo: RepoOption | null
}

export type RepoSlugTarget = {
  repo: RepoOption
  sourceContext: TaskSourceContext | null | undefined
}

export const EMPTY_REPO_SEARCH_REPOS: readonly RepoOption[] = []
export const SEARCH_DEBOUNCE_MS = 200
export const RESULT_LIMIT = 12

export type WorkItemSourceSearchProps = Pick<
  SmartWorkspaceNameFieldProps,
  | 'repos'
  | 'selectedRepo'
  | 'repoId'
  | 'value'
  | 'disabled'
  | 'textOnly'
  | 'branchesEnabled'
  | 'repoBackedSourcesDisabled'
  | 'repoBackedSearchRepos'
  | 'crossRepoSwitchTarget'
  | 'githubSourceContext'
  | 'gitlabSourceContext'
  | 'linearSourceContext'
  | 'jiraSourceContext'
  | 'githubItemType'
> & {
  sourceSelected?: boolean
  /** Smart mode lists branches before anything is typed. */
  listsBranches?: boolean
  gitlabEnabled?: boolean
  typedTextEnabled?: boolean
  defaultLinearWorkspaceId?: string
}
export type NormalizedWorkItemSourceSearchProps = WorkItemSourceSearchProps & {
  disabled: boolean
  textOnly: boolean
  branchesEnabled: boolean
  repoBackedSourcesDisabled: boolean
  repoBackedSearchRepos: readonly RepoOption[]
  crossRepoSwitchTarget: 'project' | 'task-source'
  jiraSourceContext: TaskSourceContext | null
}
