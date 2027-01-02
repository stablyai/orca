import { isStageableStatusEntry } from '#shared/source-control/listing/source-control-discard-all-sequence'
import { translate } from '@/i18n/i18n'
import { isBehindOnlyUpstream } from '#shared/git/remotes/git-upstream-status'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { EDITOR_NOT_SAVED_MESSAGE } from '@/components/editor/save/queue/editor-save-disk-precondition'
import {
  getCreatePrIntentCommitFailureNoticeMessage,
  type CreatePrIntentRunToken
} from './create-pr-intent-flow'
import { saveEditorsBeforeStage } from '../commit/git-path-mutation-editor-hold'
import type { SourceControlOperationTarget } from '../listing/operation-target'
import type { SourceControlCommitAction } from '../commit/use-commit-action'
import type { SourceControlWorktreeOperationState } from '../panel/use-worktree-operation-state'
import type { CreatePrIntentNotice } from '../commit/commit-area-types'
import type { SourceControlRemoteActionRunner } from '../sync/use-remote-action-runner'
import type { CreatePrIntentRunSnapshot } from './create-pr-intent-run-snapshot'
import type { SourceControlCreatePrIntentCommitMessage } from './use-create-pr-intent-commit-message'

/** Prepare a committed fast-forward-current branch; false stops the intent with only caller finally cleanup remaining. */
export async function runCreatePrIntentBranchPrep({
  generateCommitMessageForCreatePrIntent,
  handleCommit,
  operationStore,
  operationTarget,
  runRemoteAction,
  setCreatePrIntentNotice,
  snapshot,
  token,
  updateCommitDraft
}: {
  generateCommitMessageForCreatePrIntent: SourceControlCreatePrIntentCommitMessage['generateCommitMessageForCreatePrIntent']
  handleCommit: SourceControlCommitAction['handleCommit']
  operationStore: SourceControlWorktreeOperationState['operationStore']
  operationTarget: SourceControlOperationTarget
  runRemoteAction: SourceControlRemoteActionRunner['runRemoteAction']
  setCreatePrIntentNotice: (notice: CreatePrIntentNotice | null) => void
  snapshot: CreatePrIntentRunSnapshot
  token: CreatePrIntentRunToken
  updateCommitDraft: SourceControlWorktreeOperationState['updateCommitDraft']
}): Promise<boolean> {
  const { abortIfStale, refreshIntentSnapshot, stageLatestIntentPaths } = snapshot

  if (!(await refreshIntentSnapshot())) {
    return false
  }

  if (!snapshot.memberProof && snapshot.entries.length > 0) {
    const { worktreeId, worktreePath, target: repoTarget, connectionId } = operationTarget
    try {
      // The pull request must hold the edits on screen, as with the Stage buttons.
      await saveEditorsBeforeStage({ worktreeId, worktreePath, repoTarget, connectionId }, 'all', {
        includeStaged: true
      })
    } catch (error) {
      if (!abortIfStale()) {
        setCreatePrIntentNotice({
          tone: 'destructive',
          message: extractIpcErrorMessage(error, EDITOR_NOT_SAVED_MESSAGE)
        })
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
    setCreatePrIntentNotice({
      tone: 'muted',
      message: translate(
        'auto.components.right.sidebar.SourceControl.createPrIntentFastForwarding',
        'Updating branch…'
      )
    })
    const earlyFfResult = await runRemoteAction('fast_forward', {
      target: operationTarget
    })
    if (abortIfStale()) {
      return false
    }
    if (earlyFfResult.status === 'superseded') {
      return false
    }
    if (earlyFfResult.status !== 'ok') {
      setCreatePrIntentNotice({
        tone: 'destructive',
        message:
          earlyFfResult.status === 'failed' && earlyFfResult.error.outcomeUnknown
            ? earlyFfResult.error.message
            : translate(
                'auto.components.right.sidebar.SourceControl.createPrIntentRemoteFailed',
                'Could not update the remote branch. Retry Create PR.'
              )
      })
      return false
    }
    // The edits are in the stash with unmerged paths left; continuing would commit or publish without them.
    if (earlyFfResult.autostashConflict === true) {
      setCreatePrIntentNotice({
        tone: 'destructive',
        message: translate(
          'auto.components.right.sidebar.SourceControl.createPrIntentAutostashConflict',
          'Your uncommitted changes conflict with the updated branch. Resolve the conflicts, then retry Create PR.'
        )
      })
      return false
    }
    if (!(await refreshIntentSnapshot('fast-forward'))) {
      return false
    }
  }

  const member = snapshot.memberProof
  const pending = member && snapshot.entries.filter(isStageableStatusEntry)
  if (member && pending?.length) {
    const staged = snapshot.entries.some((entry) => entry.area === 'staged')
    if (member.refreshed || updating || staged || !operationStore.getState().draft.trim()) {
      // Bulk stage returns no proof of which blobs were added. Let the user review the resulting index.
      if (await stageLatestIntentPaths()) {
        setCreatePrIntentNotice({
          tone: 'muted',
          message: translate(
            'auto.components.right.sidebar.SourceControl.createPrIntentReviewStaged',
            'Review the staged changes, then retry Create PR.'
          )
        })
      }
      return false
    }
    member.selectedPaths = pending.map((entry) => entry.path)
  } else {
    if (!(await stageLatestIntentPaths())) {
      return false
    }
    if (!snapshot.entries.some((entry) => entry.area === 'staged')) {
      return true
    }
  }

  let message = operationStore.getState().draft.trim()
  if (!message) {
    setCreatePrIntentNotice({
      tone: 'muted',
      message: translate(
        'auto.components.right.sidebar.SourceControl.8d8f5c6c94',
        'Generating commit message…'
      )
    })
    const generated = await generateCommitMessageForCreatePrIntent(token)
    if (abortIfStale()) {
      return false
    }
    if (!generated.ok || !generated.message) {
      setCreatePrIntentNotice({
        tone: generated.reason === 'settings' ? 'muted' : 'destructive',
        message: translate(
          generated.reason === 'settings'
            ? 'auto.components.right.sidebar.SourceControl.createPrIntentConfigureAi'
            : 'auto.components.right.sidebar.SourceControl.createPrIntentGenerateFailed',
          generated.reason === 'settings'
            ? 'Add a commit message or configure Source Control AI settings.'
            : 'Could not generate a commit message. Add one and retry.'
        ),
        action: generated.reason === 'settings' ? 'settings' : undefined
      })
      return false
    }
    if (operationStore.getState().draft.trim()) {
      setCreatePrIntentNotice({
        tone: 'muted',
        message: translate(
          'auto.components.right.sidebar.SourceControl.fda060d6ce',
          'Review the commit message, then retry Create PR.'
        )
      })
      return false
    }
    message = generated.message
    updateCommitDraft(message)
  }

  setCreatePrIntentNotice({
    tone: 'muted',
    message: translate(
      'auto.components.right.sidebar.SourceControl.b75cb1fd0c',
      'Committing changes…'
    )
  })
  const committed = await handleCommit(message, {
    memberProof: snapshot.memberProof,
    skipStagedSnapshotCheck: true,
    skipActiveConflictCheck: true,
    target: operationTarget
  })
  if (abortIfStale()) {
    return false
  }
  if (!committed) {
    const { commitError: commitFailure, commitMayBeDone } = operationStore.getState()
    if (commitFailure && commitMayBeDone) {
      setCreatePrIntentNotice({ tone: 'destructive', message: commitFailure })
      return false
    }
    // Failed hooks may rewrite tracked files; restage their outputs so Create PR retries retain those changes.
    if ((await refreshIntentSnapshot('commit-failed')) && !member) {
      await stageLatestIntentPaths('commit-failed')
    }
    if (abortIfStale()) {
      return false
    }
    setCreatePrIntentNotice({
      tone: 'destructive',
      message: getCreatePrIntentCommitFailureNoticeMessage(operationStore.getState().commitError, {
        fallback: translate(
          'auto.components.right.sidebar.SourceControl.createPrIntentCommitFailed',
          'Could not commit changes. Fix the issue, then retry Create PR.'
        ),
        withSummary: (summary) =>
          translate(
            'auto.components.right.sidebar.SourceControl.createPrIntentCommitBlockedSummary',
            'Commit blocked: {{value0}} Fix the issue, then retry Create PR.',
            { value0: summary }
          )
      })
    })
    return false
  }
  return refreshIntentSnapshot()
}
