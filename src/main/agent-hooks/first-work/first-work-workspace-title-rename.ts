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
import {
  WORKSPACE_NAME_ENVIRONMENT_FAILED_HEADLINE,
  WORKSPACE_NAME_GENERATION_FAILED_HEADLINE
} from '#shared/worktree/branch-auto-rename-failure-headlines'

export async function runFolderWorkspaceTitleAutoRename(
  worktreeId: string,
  source: FirstWorkContextSource,
  deps: FirstWorkBranchRenameDeps,
  attempt: FirstWorkAttempt,
  verdicts: FirstWorkVerdictBuilders
): Promise<FirstWorkRenameVerdict> {
  const { stop, defer, failed } = verdicts
  const folderProject = deps.getFolderProject?.(worktreeId)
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

  const firstTurn = () =>
    folderProject && deps.getFolderRenameMeta?.(worktreeId)?.folderRenameSource
  const originalDisplayName = deps.getCurrentDisplayName(worktreeId)
  const changed = () =>
    deps.isPendingFirstAgentMessageRename?.(worktreeId) !== true ||
    deps.getCurrentDisplayName(worktreeId) !== originalDisplayName
  const interruption = (): FirstWorkRenameVerdict | undefined => {
    attempt.assertIncarnation()
    if (moving()) {
      return defer('project-moving', 'a WSL move started during naming')
    }
    if (changed()) {
      return stop('already-named', 'folder workspace changed during naming', true)
    }
    if (!deps.getSettings().autoRenameBranchFromWork) {
      return { ...stop('setting-off', 'auto-rename was turned off'), settles: false }
    }
    return undefined
  }
  const {
    generateBranchNameFromContext,
    resolveCommitMessageSettings: resolveTextGenerationParams
  } = await import('../../text-generation/commit-message-text-generation')
  let interrupted = interruption()
  if (interrupted) {
    return interrupted
  }
  const turnBeforeRead = firstTurn()
  const folderContext = folderProject && (await resolveFirstWorkContext(source, attempt))
  interrupted = folderProject && interruption()
  if (interrupted) {
    return interrupted
  }
  if (folderContext?.kind === 'outcome') {
    const first = firstTurn()
    if (first !== turnBeforeRead) {
      return defer('history-unreadable', 'a new turn arrived during history lookup')
    }
    return folderHistoryVerdict(worktreeId, deps, attempt, first, folderContext.outcome)
  }
  const resolvedParams = resolveTextGenerationParams(
    deps.getSettings(),
    'local',
    'branchName',
    folderProject ?? null,
    firstTurn()?.workspaceAgent ?? attempt.workspaceAgent
  )
  if (!resolvedParams.ok) {
    deps.setRenameError(worktreeId, resolvedParams.error)
    return failed(`no generation agent: ${resolvedParams.error}`, !folderProject || !!firstTurn())
  }
  const resolved = folderContext ?? (await resolveFirstWorkContext(source, attempt))
  if (resolved.kind === 'outcome') {
    return { outcome: resolved.outcome, settles: false }
  }
  const prepared = await prepareGenerationTarget(
    { worktreeId, cwd: folderPath },
    resolvedParams.params.agentId,
    deps
  )
  interrupted = interruption()
  if (interrupted) {
    return interrupted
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

  const generated = await generateBranchNameFromContext(
    resolved.context,
    resolvedParams.params,
    target,
    folderProject
      ? () =>
          attempt.isCurrent() &&
          !moving() &&
          !changed() &&
          deps.getSettings().autoRenameBranchFromWork === true
      : undefined
  )
  interrupted = interruption()
  if (interrupted) {
    return interrupted
  }
  if (!generated.success) {
    // A tool's error may echo the prompt. Keep the diagnostic output in memory only.
    const failure = folderProject
      ? { ...generated, error: WORKSPACE_NAME_GENERATION_FAILED_HEADLINE }
      : generated
    return failedGenerationVerdict(worktreeId, failure, deps)
  }

  const newDisplayName = humanizeBranchSlug(generated.slug)
  deps.setDisplayName(worktreeId, newDisplayName)
  deps.setRenameError(worktreeId, null)
  deps.onRenamed(folderProject?.id ?? worktreeId)
  console.info('[auto-branch-rename] renamed folder workspace title')
  return { outcome: { kind: 'renamed' }, settles: true }
}

function folderHistoryVerdict(
  worktreeId: string,
  deps: FirstWorkBranchRenameDeps,
  attempt: FirstWorkAttempt,
  first: FirstWorkRenameVerdict['historySource'],
  result: FirstWorkRenameVerdict['outcome']
): FirstWorkRenameVerdict {
  let outcome = result
  try {
    if (outcome.kind === 'ineligible' && outcome.reason === 'first-message-unavailable') {
      if (first && attempt.isCurrent()) {
        deps.setFolderRenameSource?.(worktreeId, undefined)
      }
      return { outcome, settles: !!first }
    }
    if (
      first &&
      outcome.kind === 'deferred' &&
      outcome.reason === 'history-unreadable' &&
      !deps.getFolderRenameMeta?.(worktreeId)?.firstAgentMessageRenameError
    ) {
      deps.setRenameError(worktreeId, WORKSPACE_NAME_GENERATION_FAILED_HEADLINE)
    }
  } catch {
    console.warn('[auto-branch-rename] could not save history result')
    outcome = { kind: 'deferred', reason: 'history-unreadable' }
  }
  return {
    outcome,
    settles: false,
    generationFailed: first ? true : undefined,
    historySource: first
  }
}
