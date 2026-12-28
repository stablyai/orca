import type { GitStatusResult } from '../../../../../../shared/git/status/git-status-types'
import { omitWorktreeRecordKey as omitKey } from '../bounded-worktree-record'
import type { EditorGitSlice } from '../types/editor-git-slice'

type MarkerMaps = Pick<
  EditorGitSlice,
  | 'gitStatusIgnoreCaseByWorktree'
  | 'gitRebaseIndexObservationByWorktree'
  | 'gitOperationRunIdentityByWorktree'
  | 'gitPreparedCommitMessageByWorktree'
>

/**
 * Per-read status metadata (core.ignorecase, rebase index observation, paused run identity,
 * prepared commit message). Returns null when unchanged, so an identical status read stays a no-op.
 */
export function nextOperationMarkerMaps(
  state: MarkerMaps,
  worktreeId: string,
  status: Pick<
    GitStatusResult,
    'ignoreCase' | 'rebaseIndexObservation' | 'operationRunIdentity' | 'preparedCommitMessage'
  >
): MarkerMaps | null {
  const nextIgnoreCase = status.ignoreCase === true
  const ignoreCaseUnchanged =
    (state.gitStatusIgnoreCaseByWorktree?.[worktreeId] === true) === nextIgnoreCase
  const indexObservation = status.rebaseIndexObservation
  const runIdentity = status.operationRunIdentity
  const indexUnchanged =
    state.gitRebaseIndexObservationByWorktree?.[worktreeId] === indexObservation
  const runUnchanged = state.gitOperationRunIdentityByWorktree?.[worktreeId] === runIdentity
  const prepared = status.preparedCommitMessage
  const preparedMessages = state.gitPreparedCommitMessageByWorktree ?? {}
  const preparedUnchanged = preparedMessages[worktreeId] === prepared
  if (ignoreCaseUnchanged && indexUnchanged && runUnchanged && preparedUnchanged) {
    return null
  }
  return {
    gitStatusIgnoreCaseByWorktree: ignoreCaseUnchanged
      ? state.gitStatusIgnoreCaseByWorktree
      : nextIgnoreCase
        ? { ...state.gitStatusIgnoreCaseByWorktree, [worktreeId]: true as const }
        : omitKey(state.gitStatusIgnoreCaseByWorktree ?? {}, worktreeId),
    gitRebaseIndexObservationByWorktree: indexUnchanged
      ? state.gitRebaseIndexObservationByWorktree
      : { ...state.gitRebaseIndexObservationByWorktree, [worktreeId]: indexObservation },
    gitOperationRunIdentityByWorktree: runUnchanged
      ? state.gitOperationRunIdentityByWorktree
      : { ...state.gitOperationRunIdentityByWorktree, [worktreeId]: runIdentity },
    gitPreparedCommitMessageByWorktree: preparedUnchanged
      ? state.gitPreparedCommitMessageByWorktree
      : prepared === undefined
        ? omitKey(preparedMessages, worktreeId)
        : { ...preparedMessages, [worktreeId]: prepared }
  }
}
