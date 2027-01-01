import { translate } from '@/i18n/i18n'
import type { CreatePrIntentNotice } from '../commit/commit-area-types'
import type { SourceControlRemoteActionRunner } from '../sync/use-remote-action-runner'

type RemoteActionResult = Awaited<ReturnType<SourceControlRemoteActionRunner['runRemoteAction']>>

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
