import { translate } from '@/i18n/i18n'
import {
  getCreatePrIntentCommitFailureNoticeMessage,
  type CreatePrIntentRunToken
} from './create-pr-intent-flow'
import type { SourceControlOperationTarget } from '../listing/operation-target'
import type { SourceControlCommitAction } from '../commit/use-commit-action'
import type { SourceControlWorktreeOperationState } from '../panel/use-worktree-operation-state'
import type { CreatePrIntentNotice } from '../commit/commit-area-types'
import type { CreatePrIntentRunSnapshot } from './create-pr-intent-run-snapshot'
import type { SourceControlCreatePrIntentCommitMessage } from './use-create-pr-intent-commit-message'

export type CreatePrIntentCommitStepContext = {
  generateCommitMessageForCreatePrIntent: SourceControlCreatePrIntentCommitMessage['generateCommitMessageForCreatePrIntent']
  handleCommit: SourceControlCommitAction['handleCommit']
  operationStore: SourceControlWorktreeOperationState['operationStore']
  operationTarget: SourceControlOperationTarget
  setCreatePrIntentNotice: (notice: CreatePrIntentNotice | null) => void
  snapshot: CreatePrIntentRunSnapshot
  token: CreatePrIntentRunToken
  updateCommitDraft: SourceControlWorktreeOperationState['updateCommitDraft']
}

/** Commits what the run has staged or selected; false stops the intent, with a notice unless it went stale. */
export async function runCreatePrIntentCommitStep(
  context: CreatePrIntentCommitStepContext
): Promise<boolean> {
  const { handleCommit, operationTarget, setCreatePrIntentNotice, snapshot } = context
  const message = await resolveCommitMessage(context)
  if (!message) {
    return false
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
  if (snapshot.abortIfStale()) {
    return false
  }
  if (!committed) {
    await handleFailedCommit(context)
    return false
  }
  return snapshot.refreshIntentSnapshot()
}

/** The user's draft, else a generated message. Null when the user has to act first or the run went stale. */
async function resolveCommitMessage({
  generateCommitMessageForCreatePrIntent,
  operationStore,
  setCreatePrIntentNotice,
  snapshot,
  token,
  updateCommitDraft
}: CreatePrIntentCommitStepContext): Promise<string | null> {
  const draft = operationStore.getState().draft.trim()
  if (draft) {
    return draft
  }
  setCreatePrIntentNotice({
    tone: 'muted',
    message: translate(
      'auto.components.right.sidebar.SourceControl.8d8f5c6c94',
      'Generating commit message…'
    )
  })
  const generated = await generateCommitMessageForCreatePrIntent(token)
  if (snapshot.abortIfStale()) {
    return null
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
    return null
  }
  if (operationStore.getState().draft.trim()) {
    setCreatePrIntentNotice({
      tone: 'muted',
      message: translate(
        'auto.components.right.sidebar.SourceControl.fda060d6ce',
        'Review the commit message, then retry Create PR.'
      )
    })
    return null
  }
  updateCommitDraft(generated.message)
  return generated.message
}

async function handleFailedCommit({
  operationStore,
  setCreatePrIntentNotice,
  snapshot
}: CreatePrIntentCommitStepContext): Promise<void> {
  const { commitError, commitMayBeDone } = operationStore.getState()
  if (commitError && commitMayBeDone) {
    setCreatePrIntentNotice({ tone: 'destructive', message: commitError })
    return
  }
  // Failed hooks may rewrite tracked files; restage their outputs so Create PR retries retain those changes.
  if ((await snapshot.refreshIntentSnapshot('commit-failed')) && !snapshot.memberProof) {
    await snapshot.stageLatestIntentPaths('commit-failed')
  }
  if (snapshot.abortIfStale()) {
    return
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
}
