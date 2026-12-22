import type { Repo } from '../../../shared/repository/repo-types'
import { isWslMoveRepoBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { humanizeBranchSlug } from '../../../shared/source-control/ai/naming/branch-name-from-work'
import { prepareGenerationTarget } from './first-work-generation-target'
import type { FirstWorkBranchRenameDeps } from './first-work-branch-rename'
import {
  failedGenerationVerdict,
  unpreparedTargetVerdict,
  resolveFirstWorkContext,
  type FirstWorkContextSource,
  type FirstWorkVerdictBuilders
} from './first-work-rename-verdicts'
import type { FirstWorkAttempt, FirstWorkRenameVerdict } from './first-work-rename-attempts'
import { WORKSPACE_NAME_ENVIRONMENT_FAILED_HEADLINE } from '../../../shared/worktree/branch-auto-rename-failure-headlines'

export async function runFolderWorkspaceTitleAutoRename(
  worktreeId: string,
  source: FirstWorkContextSource,
  deps: FirstWorkBranchRenameDeps,
  attempt: FirstWorkAttempt,
  verdicts: FirstWorkVerdictBuilders,
  folderProject?: Repo
): Promise<FirstWorkRenameVerdict> {
  const { stop, defer, failed } = verdicts
  const moving = () =>
    folderProject
      ? isWslMoveRepoBlocked(folderProject)
      : deps.isFolderWorkspaceWslMoveBlocked?.(worktreeId)
  if (moving()) {
    return defer('project-moving', 'a WSL move is taking the workspace')
  }
  if (deps.isPendingFirstAgentMessageRename?.(worktreeId) !== true) {
    return stop('already-named', 'folder workspace is not pending title rename', true)
  }
  const folderPath = deps.getFolderWorkspacePath?.(worktreeId)
  if (!folderPath) {
    return stop('unavailable', 'folder workspace path unavailable')
  }

  const originalDisplayName = deps.getCurrentDisplayName(worktreeId)
  const settings = deps.getSettings()
  const {
    generateBranchNameFromContext,
    resolveCommitMessageSettings: resolveTextGenerationParams
  } = await import('../../text-generation/commit-message-text-generation')
  const resolvedParams = resolveTextGenerationParams(
    settings,
    'local',
    'branchName',
    folderProject ?? null
  )
  if (!resolvedParams.ok) {
    deps.setRenameError(worktreeId, resolvedParams.error)
    return failed(`no generation agent: ${resolvedParams.error}`, true)
  }
  const resolved = await resolveFirstWorkContext(source, attempt)
  if (resolved.kind === 'outcome') {
    return { outcome: resolved.outcome, settles: false }
  }
  const prepared = await prepareGenerationTarget(
    { worktreeId, cwd: folderPath },
    resolvedParams.params.agentId,
    deps
  )
  if (moving()) {
    return defer('project-moving', 'a WSL move started during preparation')
  }
  if (prepared.kind !== 'ready') {
    return unpreparedTargetVerdict(
      prepared,
      worktreeId,
      WORKSPACE_NAME_ENVIRONMENT_FAILED_HEADLINE,
      deps,
      verdicts
    )
  }
  const { target } = prepared

  // Target preparation awaits; a replaced workspace must not launch generation.
  attempt.assertIncarnation()
  const changed = () =>
    deps.isPendingFirstAgentMessageRename?.(worktreeId) !== true ||
    deps.getCurrentDisplayName(worktreeId) !== originalDisplayName
  if (changed()) {
    return stop('already-named', 'folder workspace changed during preparation', true)
  }
  if (!deps.getSettings().autoRenameBranchFromWork) {
    return {
      ...stop('setting-off', 'auto-rename was turned off during preparation'),
      settles: false
    }
  }
  const generated = await generateBranchNameFromContext(
    resolved.context,
    resolvedParams.params,
    target,
    () =>
      attempt.isCurrent() &&
      !moving() &&
      !changed() &&
      deps.getSettings().autoRenameBranchFromWork === true
  )
  // Generation may outlive a manual rename or workspace removal.
  if (changed()) {
    return stop('already-named', 'folder workspace changed during generation', true)
  }
  if (moving()) {
    return defer('project-moving', 'a WSL move started during generation')
  }
  if (!generated.success) {
    return failedGenerationVerdict(worktreeId, generated, deps, verdicts)
  }
  if (!deps.getSettings().autoRenameBranchFromWork) {
    return {
      ...stop('setting-off', 'auto-rename was turned off during generation'),
      settles: false
    }
  }

  const newDisplayName = humanizeBranchSlug(generated.slug)
  deps.setDisplayName(worktreeId, newDisplayName)
  deps.setRenameError(worktreeId, null)
  deps.onRenamed(folderProject?.id ?? worktreeId)
  console.info(`[auto-branch-rename] renamed folder workspace title -> "${newDisplayName}"`)
  return { outcome: { kind: 'renamed' }, settles: true }
}
