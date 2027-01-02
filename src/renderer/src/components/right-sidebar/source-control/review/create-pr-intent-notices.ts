import { EDITOR_NOT_SAVED_MESSAGE } from '@/components/editor/save/queue/editor-save-disk-precondition'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { resolveCreatePrIntentRemoteStep } from '#shared/source-control/decisions/source-control-create-review-intent'
import type { CreatePrIntentNotice } from '../commit/commit-area-types'
import type { SourceControlRemoteActionRunner } from '../sync/use-remote-action-runner'
import { getCreatePrIntentCommitFailureNoticeMessage } from './create-pr-intent-flow'

type RemoteActionResult = Awaited<ReturnType<SourceControlRemoteActionRunner['runRemoteAction']>>

export type CreatePrIntentRemoteStep = Exclude<
  ReturnType<typeof resolveCreatePrIntentRemoteStep>,
  'blocked' | 'none'
>

export function saveFailedNotice(error: unknown): CreatePrIntentNotice {
  return { tone: 'destructive', message: extractIpcErrorMessage(error, EDITOR_NOT_SAVED_MESSAGE) }
}

export function updatingBranchNotice(): CreatePrIntentNotice {
  return {
    tone: 'muted',
    message: translate(
      'auto.components.right.sidebar.SourceControl.createPrIntentFastForwarding',
      'Updating branch…'
    )
  }
}

/** An unknown outcome keeps its own message: a retry could repeat a step that did land. */
export function remoteStepFailedNotice(result: RemoteActionResult): CreatePrIntentNotice {
  return {
    tone: 'destructive',
    message:
      result.status === 'failed' && result.error.outcomeUnknown
        ? result.error.message
        : translate(
            'auto.components.right.sidebar.SourceControl.createPrIntentRemoteFailed',
            'Could not update the remote branch. Retry Create PR.'
          )
  }
}

export function autostashConflictNotice(): CreatePrIntentNotice {
  return {
    tone: 'destructive',
    message: translate(
      'auto.components.right.sidebar.SourceControl.createPrIntentAutostashConflict',
      'Your uncommitted changes conflict with the updated branch. Resolve the conflicts, then retry Create PR.'
    )
  }
}

export function reviewStagedNotice(): CreatePrIntentNotice {
  return {
    tone: 'muted',
    message: translate(
      'auto.components.right.sidebar.SourceControl.createPrIntentReviewStaged',
      'Review the staged changes, then retry Create PR.'
    )
  }
}

export function generatingMessageNotice(): CreatePrIntentNotice {
  return {
    tone: 'muted',
    message: translate(
      'auto.components.right.sidebar.SourceControl.8d8f5c6c94',
      'Generating commit message…'
    )
  }
}

export function generateFailedNotice(needsSettings: boolean): CreatePrIntentNotice {
  return {
    tone: needsSettings ? 'muted' : 'destructive',
    message: translate(
      needsSettings
        ? 'auto.components.right.sidebar.SourceControl.createPrIntentConfigureAi'
        : 'auto.components.right.sidebar.SourceControl.createPrIntentGenerateFailed',
      needsSettings
        ? 'Add a commit message or configure Source Control AI settings.'
        : 'Could not generate a commit message. Add one and retry.'
    ),
    action: needsSettings ? 'settings' : undefined
  }
}

export function reviewMessageNotice(): CreatePrIntentNotice {
  return {
    tone: 'muted',
    message: translate(
      'auto.components.right.sidebar.SourceControl.fda060d6ce',
      'Review the commit message, then retry Create PR.'
    )
  }
}

export function committingNotice(): CreatePrIntentNotice {
  return {
    tone: 'muted',
    message: translate(
      'auto.components.right.sidebar.SourceControl.b75cb1fd0c',
      'Committing changes…'
    )
  }
}

export function commitFailedNotice(
  commitError: Parameters<typeof getCreatePrIntentCommitFailureNoticeMessage>[0]
): CreatePrIntentNotice {
  return {
    tone: 'destructive',
    message: getCreatePrIntentCommitFailureNoticeMessage(commitError, {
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
  }
}

// Keep translation keys literal so catalog verification can find them statically.
export function remoteStepProgressNotice(
  remoteStep: CreatePrIntentRemoteStep
): CreatePrIntentNotice {
  switch (remoteStep) {
    case 'publish':
      return {
        tone: 'muted',
        message: translate(
          'auto.components.right.sidebar.SourceControl.createPrIntentPublishing',
          'Publishing branch…'
        )
      }
    case 'force_push':
      return {
        tone: 'muted',
        message: translate(
          'auto.components.right.sidebar.SourceControl.createPrIntentForcePushing',
          'Force pushing with lease…'
        )
      }
    case 'fast_forward':
      return updatingBranchNotice()
    case 'push':
      return {
        tone: 'muted',
        message: translate(
          'auto.components.right.sidebar.SourceControl.createPrIntentPushing',
          'Pushing commits…'
        )
      }
  }
}
