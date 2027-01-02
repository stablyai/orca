import { isStageableStatusEntry } from '#shared/source-control/listing/source-control-discard-all-sequence'
import { isBehindOnlyUpstream } from '#shared/git/remotes/git-upstream-status'
import type { CreatePrIntentRunToken } from './create-pr-intent-flow'
import { saveEditorsBeforeStage } from '../commit/git-path-mutation-editor-hold'
import type { SourceControlOperationTarget } from '../listing/operation-target'
import type { SourceControlCommitAction } from '../commit/use-commit-action'
import type { SourceControlWorktreeOperationState } from '../panel/use-worktree-operation-state'
import type { CreatePrIntentNotice } from '../commit/commit-area-types'
import type { SourceControlRemoteActionRunner } from '../sync/use-remote-action-runner'
import {
  autostashConflictNotice,
  commitFailedNotice,
  committingNotice,
  generateFailedNotice,
  generatingMessageNotice,
  remoteStepFailedNotice,
  reviewMessageNotice,
  reviewStagedNotice,
  saveFailedNotice,
  updatingBranchNotice
} from './create-pr-intent-notices'
import type { CreatePrIntentRunSnapshot } from './create-pr-intent-run-snapshot'
import type { SourceControlCreatePrIntentCommitMessage } from './use-create-pr-intent-commit-message'

type BranchPrepContext = {
  generateCommitMessageForCreatePrIntent: SourceControlCreatePrIntentCommitMessage['generateCommitMessageForCreatePrIntent']
  handleCommit: SourceControlCommitAction['handleCommit']
  operationStore: SourceControlWorktreeOperationState['operationStore']
  operationTarget: SourceControlOperationTarget
  runRemoteAction: SourceControlRemoteActionRunner['runRemoteAction']
  setCreatePrIntentNotice: (notice: CreatePrIntentNotice | null) => void
  snapshot: CreatePrIntentRunSnapshot
  token: CreatePrIntentRunToken
  updateCommitDraft: SourceControlWorktreeOperationState['updateCommitDraft']
}

/**
 * Prepare a committed fast-forward-current branch; false stops the intent with only caller finally cleanup remaining.
 * Every wait stays here: an async helper would yield between a stale check and the step it guards.
 */
export async function runCreatePrIntentBranchPrep(context: BranchPrepContext): Promise<boolean> {
  const { operationStore, operationTarget, setCreatePrIntentNotice: setNotice, snapshot } = context
  const { abortIfStale, refreshIntentSnapshot, stageLatestIntentPaths } = snapshot

  if (!(await refreshIntentSnapshot())) {
    return false
  }

  if (!snapshot.memberProof && snapshot.entries.length > 0) {
    try {
      await saveOpenEdits(operationTarget)
    } catch (error) {
      if (!abortIfStale()) {
        setNotice(saveFailedNotice(error))
      }
      return false
    }
    if (abortIfStale() || !(await refreshIntentSnapshot('save'))) {
      return false
    }
  }

  // Fast-forward behind-only before commit to avoid creating divergence; ff-only never auto-merges.
  const updating = isBehindOnlyUpstream(snapshot.upstreamStatus)
  if (updating) {
    setNotice(updatingBranchNotice())
    const result = await context.runRemoteAction('fast_forward', { target: operationTarget })
    if (abortIfStale() || result.status === 'superseded') {
      return false
    }
    if (result.status !== 'ok') {
      setNotice(remoteStepFailedNotice(result))
      return false
    }
    // The edits are in the stash with unmerged paths left; continuing would commit or publish without them.
    if (result.autostashConflict === true) {
      setNotice(autostashConflictNotice())
      return false
    }
    if (!(await refreshIntentSnapshot('fast-forward'))) {
      return false
    }
  }

  const member = snapshot.memberProof
  const pending = member ? snapshot.entries.filter(isStageableStatusEntry) : []
  if (member && pending.length > 0) {
    const staged = hasStagedEntry(snapshot)
    if (member.refreshed || updating || staged || !operationStore.getState().draft.trim()) {
      // Bulk stage returns no proof of which blobs were added. Let the user review the resulting index.
      if (await stageLatestIntentPaths()) {
        setNotice(reviewStagedNotice())
      }
      return false
    }
    member.selectedPaths = pending.map((entry) => entry.path)
  } else {
    if (!(await stageLatestIntentPaths())) {
      return false
    }
    if (!hasStagedEntry(snapshot)) {
      return true
    }
  }

  let message = operationStore.getState().draft.trim()
  if (!message) {
    setNotice(generatingMessageNotice())
    const generated = await context.generateCommitMessageForCreatePrIntent(context.token)
    if (abortIfStale()) {
      return false
    }
    message = acceptGeneratedMessage(context, generated)
    if (!message) {
      return false
    }
  }

  setNotice(committingNotice())
  const committed = await context.handleCommit(message, {
    memberProof: snapshot.memberProof,
    skipStagedSnapshotCheck: true,
    skipActiveConflictCheck: true,
    target: operationTarget
  })
  if (abortIfStale()) {
    return false
  }
  if (!committed) {
    const { commitError, commitMayBeDone } = operationStore.getState()
    if (commitError && commitMayBeDone) {
      setNotice({ tone: 'destructive', message: commitError })
      return false
    }
    // Failed hooks may rewrite tracked files; restage their outputs so Create PR retries retain those changes.
    if ((await refreshIntentSnapshot('commit-failed')) && !member) {
      await stageLatestIntentPaths('commit-failed')
    }
    if (!abortIfStale()) {
      setNotice(commitFailedNotice(operationStore.getState().commitError))
    }
    return false
  }
  return refreshIntentSnapshot()
}

/** The pull request must hold the edits on screen, as with the Stage buttons. */
function saveOpenEdits({
  worktreeId,
  worktreePath,
  target: repoTarget,
  connectionId
}: SourceControlOperationTarget): Promise<unknown> {
  return saveEditorsBeforeStage({ worktreeId, worktreePath, repoTarget, connectionId }, 'all', {
    includeStaged: true
  })
}

function hasStagedEntry(snapshot: CreatePrIntentRunSnapshot): boolean {
  return snapshot.entries.some((entry) => entry.area === 'staged')
}

/** Puts a usable message in the draft; '' when the user has to act first, with a notice. */
function acceptGeneratedMessage(
  { operationStore, setCreatePrIntentNotice, updateCommitDraft }: BranchPrepContext,
  generated: Awaited<ReturnType<BranchPrepContext['generateCommitMessageForCreatePrIntent']>>
): string {
  if (!generated.ok || !generated.message) {
    setCreatePrIntentNotice(generateFailedNotice(generated.reason === 'settings'))
    return ''
  }
  // The user typed a message while ours was written.
  if (operationStore.getState().draft.trim()) {
    setCreatePrIntentNotice(reviewMessageNotice())
    return ''
  }
  updateCommitDraft(generated.message)
  return generated.message
}
