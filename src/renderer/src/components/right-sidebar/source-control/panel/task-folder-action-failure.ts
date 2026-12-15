import { ellipsizeCodeUnits } from '../../../../../../shared/text/surrogate-safe-text-slice'
import { stripCredentialsFromMessage } from '../../../../../../shared/git/remotes/git-remote-error'
import {
  buildFixCommitFailurePrompt,
  hasExpandedCommitFailureDetails,
  summarizeCommitFailure
} from '../../../../../../shared/source-control/recovery/source-control-commit-failure'
import {
  buildFixPushFailurePrompt,
  buildFixRejectedPushPrompt,
  hasExpandedPushFailureDetails,
  isPushHookFailure,
  sanitizePushFailureDetails,
  summarizePushFailure
} from '../../../../../../shared/source-control/recovery/source-control-push-failure'
import type {
  GitFileStatus,
  GitStatusEntry
} from '../../../../../../shared/git/status/git-status-types'
import type {
  MultiRepoFileChange,
  MultiRepoRepositoryStatus
} from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import { stripAnsiEscapeSequences } from '../../../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import type { SourceControlRecoveryKind } from '../commit/recovery-notice'
import { getSourceControlRecoveryFailureKindLabel } from '../sync/push-recovery'

type FailureEntry = Pick<GitStatusEntry, 'path' | 'status' | 'area'>

const STATUS_BY_CODE: readonly (readonly [string, GitFileStatus])[] = [
  ['A', 'added'],
  ['D', 'deleted'],
  ['R', 'renamed'],
  ['C', 'copied']
]

export type TaskFolderRepoActionFailure = {
  rootPath: string
  relativePath: string
  displayName: string
  branch: string | null
  /** Files the commit included, or the repository's changes for a push. */
  entries: FailureEntry[]
  message: string
}

// Detail text longer than the card's 3 clamped lines show in a narrow sidebar.
const CLIPPED_SUMMARY_LENGTH = 60

export function repoActionFailure(
  {
    rootPath,
    relativePath,
    displayName,
    branch
  }: Pick<MultiRepoRepositoryStatus, 'rootPath' | 'relativePath' | 'displayName' | 'branch'>,
  changes: readonly MultiRepoFileChange[],
  message: string
): TaskFolderRepoActionFailure {
  const entries = changes.map(toFailureEntry)
  const clean = stripCredentialsFromMessage(stripAnsiEscapeSequences(message))
  return { rootPath, relativePath, displayName, branch, entries, message: clean }
}

function toFailureEntry(change: MultiRepoFileChange): FailureEntry {
  const code = change.staged ? change.indexStatus : change.worktreeStatus
  const status = change.untracked
    ? 'untracked'
    : (STATUS_BY_CODE.find(([letter]) => code.includes(letter))?.[1] ?? 'modified')
  const area = change.untracked ? 'untracked' : change.staged ? 'staged' : 'unstaged'
  return { path: change.path, status, area }
}

export type TaskFolderActionFailure = {
  action: SourceControlRecoveryKind
  commitMessage: string
  repositories: TaskFolderRepoActionFailure[]
}

export type TaskFolderActionFailureNotice = {
  recoveryKind: SourceControlRecoveryKind
  summary: string
  detailText: string
  hasDetails: boolean
  kindLabel: string | null
  recoveryCwd: string
  prompt: string
}

// Git prints the remote banner ("To <url>") before the line that explains a rejected push.
function rejectionLine(detailText: string): string | undefined {
  return detailText
    .split('\n')
    .map((line) => line.trim())
    .find((line) => /^(?:! |error:|fatal:|remote: error)/i.test(line))
}

/** Projects the failures visible on a repository tab (`scope`) or `'all'` into one recovery notice. */
export function projectTaskFolderActionFailure(
  failure: TaskFolderActionFailure | null,
  scope: string,
  taskFolderRoot: string
): TaskFolderActionFailureNotice | null {
  if (!failure) {
    return null
  }
  const batch = scope === 'all'
  const visible = failure.repositories.filter((repo) => batch || repo.rootPath === scope)
  if (!visible.length) {
    return null
  }
  const push = failure.action === 'push'
  const repos = visible.map((repo) => {
    const detailText = push
      ? sanitizePushFailureDetails(repo.message)
      : stripAnsiEscapeSequences(repo.message)
    const summary = push
      ? (!isPushHookFailure(repo.message) && rejectionLine(detailText)) ||
        summarizePushFailure(repo.message)
      : summarizeCommitFailure(repo.message)
    return {
      ...repo,
      summary,
      label: batch ? `${repo.displayName}: ${summary}` : summary,
      detailText,
      hasDetails:
        detailText.length > CLIPPED_SUMMARY_LENGTH ||
        (push
          ? hasExpandedPushFailureDetails(repo.message, summary)
          : hasExpandedCommitFailureDetails(repo.message, summary))
    }
  })
  const only = repos.length === 1 ? repos[0] : null
  const summary = repos.map((repo) => ellipsizeCodeUnits(repo.label, 200)).join('\n')
  const detailText = only
    ? only.detailText
    : repos
        .map((repo) => `=== ${repo.displayName} (${repo.rootPath}) ===\n${repo.detailText}`)
        .join('\n\n')
  const recoveryCwd = only ? only.rootPath : taskFolderRoot
  const branches = new Set(repos.map((repo) => repo.branch))
  const branchName = branches.size === 1 ? (repos[0].branch ?? null) : null
  // Grouped recovery runs at the task folder root, so prefix paths with each repository.
  const entries = repos.flatMap((repo) =>
    only
      ? repo.entries
      : repo.entries.map((e) => ({ ...e, path: `${repo.relativePath}/${e.path}` }))
  )
  const buildPushPrompt = repos.every((repo) => isPushHookFailure(repo.message))
    ? buildFixPushFailurePrompt
    : buildFixRejectedPushPrompt
  const basePrompt = push
    ? buildPushPrompt({
        summary,
        error: detailText,
        entries,
        worktreePath: recoveryCwd,
        branchName
      })
    : buildFixCommitFailurePrompt({
        summary,
        error: detailText,
        entries,
        worktreePath: recoveryCwd,
        commitMessage: failure.commitMessage
      })
  // The task folder root may be a plain folder, so name each repository the agent must enter.
  const repositoriesNote = [
    'The worktree below is a task folder that may not be a Git repository. Each of these checkouts is its own Git repository; run git commands inside it:',
    ...repos.map((repo) => `- ${JSON.stringify(repo.rootPath)}`),
    '',
    ''
  ].join('\n')
  return {
    recoveryKind: failure.action,
    summary,
    detailText,
    hasDetails: only ? only.hasDetails : true,
    kindLabel:
      repos.map((repo) => getSourceControlRecoveryFailureKindLabel(repo.summary)).find(Boolean) ??
      null,
    recoveryCwd,
    prompt: only ? basePrompt : `${repositoriesNote}${basePrompt}`
  }
}

/** Stores a new failure, leaving a repository tab where none of the failed repositories would show. */
export function recordActionFailure(
  scope: string,
  next: TaskFolderActionFailure,
  unresolved: TaskFolderActionFailure[]
): { actionFailures: TaskFolderActionFailure[]; scope?: string } {
  const previous = unresolved.find((item) => item.action === next.action)
  const { repositories } = next
  const actionFailure = previous
    ? {
        ...next,
        commitMessage: previous.commitMessage === next.commitMessage ? next.commitMessage : '',
        repositories: [...repositories, ...previous.repositories]
      }
    : next
  const actionFailures = [
    actionFailure,
    ...unresolved.filter((item) => item.action !== next.action)
  ]
  if (scope === 'all' || repositories.some((repo) => repo.rootPath === scope)) {
    return { actionFailures }
  }
  return { actionFailures, scope: repositories.length === 1 ? repositories[0].rootPath : 'all' }
}

export function clearRetriedFailures(
  failures: TaskFolderActionFailure[],
  action: SourceControlRecoveryKind,
  roots: string[]
): TaskFolderActionFailure[] {
  const retried = new Set(roots)
  return failures.flatMap((failure) => {
    if (failure.action !== action) {
      return [failure]
    }
    const repositories = failure.repositories.filter((repo) => !retried.has(repo.rootPath))
    return repositories.length ? [{ ...failure, repositories }] : []
  })
}
