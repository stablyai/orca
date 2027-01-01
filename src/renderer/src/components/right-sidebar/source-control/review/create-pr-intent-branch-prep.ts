import { isStageableStatusEntry } from '#shared/source-control/listing/source-control-discard-all-sequence'
import { translate } from '@/i18n/i18n'
import { isBehindOnlyUpstream } from '#shared/git/remotes/git-upstream-status'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { EDITOR_NOT_SAVED_MESSAGE } from '@/components/editor/save/queue/editor-save-disk-precondition'
import { saveEditorsBeforeStage } from '../commit/git-path-mutation-editor-hold'
import type { SourceControlRemoteActionRunner } from '../sync/use-remote-action-runner'
import {
  runCreatePrIntentCommitStep,
  type CreatePrIntentCommitStepContext
} from './create-pr-intent-commit-step'
import { remoteStepFailedNotice, updatingBranchNotice } from './create-pr-intent-remote-notice'

type BranchPrepContext = CreatePrIntentCommitStepContext & {
  runRemoteAction: SourceControlRemoteActionRunner['runRemoteAction']
}

/** Prepare a committed fast-forward-current branch; false stops the intent with only caller finally cleanup remaining. */
export async function runCreatePrIntentBranchPrep(context: BranchPrepContext): Promise<boolean> {
  const { snapshot } = context
  if (!(await snapshot.refreshIntentSnapshot())) {
    return false
  }
  if (!snapshot.memberProof && snapshot.entries.length > 0 && !(await saveOpenEdits(context))) {
    return false
  }
  // Fast-forward behind-only before commit to avoid creating divergence; ff-only never auto-merges.
  const updating = isBehindOnlyUpstream(snapshot.upstreamStatus)
  if (updating && !(await fastForwardBranch(context))) {
    return false
  }
  const changes = await collectChangesToCommit(context, updating)
  if (changes !== 'ready') {
    return changes === 'none'
  }
  return runCreatePrIntentCommitStep(context)
}

/** The pull request must hold the edits on screen, as with the Stage buttons. */
async function saveOpenEdits({
  operationTarget,
  setCreatePrIntentNotice,
  snapshot
}: BranchPrepContext): Promise<boolean> {
  const { worktreeId, worktreePath, target: repoTarget, connectionId } = operationTarget
  try {
    await saveEditorsBeforeStage({ worktreeId, worktreePath, repoTarget, connectionId }, 'all', {
      includeStaged: true
    })
  } catch (error) {
    if (!snapshot.abortIfStale()) {
      setCreatePrIntentNotice({
        tone: 'destructive',
        message: extractIpcErrorMessage(error, EDITOR_NOT_SAVED_MESSAGE)
      })
    }
    return false
  }
  return !snapshot.abortIfStale() && snapshot.refreshIntentSnapshot('save')
}

async function fastForwardBranch({
  operationTarget,
  runRemoteAction,
  setCreatePrIntentNotice,
  snapshot
}: BranchPrepContext): Promise<boolean> {
  setCreatePrIntentNotice(updatingBranchNotice())
  const result = await runRemoteAction('fast_forward', { target: operationTarget })
  if (snapshot.abortIfStale() || result.status === 'superseded') {
    return false
  }
  if (result.status !== 'ok') {
    setCreatePrIntentNotice(remoteStepFailedNotice(result))
    return false
  }
  // The edits are in the stash with unmerged paths left; continuing would commit or publish without them.
  if (result.autostashConflict === true) {
    setCreatePrIntentNotice({
      tone: 'destructive',
      message: translate(
        'auto.components.right.sidebar.SourceControl.createPrIntentAutostashConflict',
        'Your uncommitted changes conflict with the updated branch. Resolve the conflicts, then retry Create PR.'
      )
    })
    return false
  }
  return snapshot.refreshIntentSnapshot('fast-forward')
}

/** Stages for the commit, or selects a task folder member's reviewed paths for it. */
async function collectChangesToCommit(
  { operationStore, setCreatePrIntentNotice, snapshot }: BranchPrepContext,
  updated: boolean
): Promise<'ready' | 'none' | 'stop'> {
  const member = snapshot.memberProof
  const hasStaged = (): boolean => snapshot.entries.some((entry) => entry.area === 'staged')
  const pending = member ? snapshot.entries.filter(isStageableStatusEntry) : []
  if (!member || pending.length === 0) {
    if (!(await snapshot.stageLatestIntentPaths())) {
      return 'stop'
    }
    return hasStaged() ? 'ready' : 'none'
  }
  const staged = hasStaged()
  if (!member.refreshed && !updated && !staged && operationStore.getState().draft.trim()) {
    member.selectedPaths = pending.map((entry) => entry.path)
    return 'ready'
  }
  // Bulk stage returns no proof of which blobs were added. Let the user review the resulting index.
  if (await snapshot.stageLatestIntentPaths()) {
    setCreatePrIntentNotice({
      tone: 'muted',
      message: translate(
        'auto.components.right.sidebar.SourceControl.createPrIntentReviewStaged',
        'Review the staged changes, then retry Create PR.'
      )
    })
  }
  return 'stop'
}
