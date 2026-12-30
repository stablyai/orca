import type { ActiveAgentNotesSendResult } from '../../messaging/terminal/active-agent-note-send-result'
import type { StructuredPromptDeliveryResult } from '../structured-agent-session-launch-callers'

/** Delivered releases notes once host/composer owns the text; failure is omitted when the chat already reports startup/cancellation. */
export type NewAgentPromptOutcome = { delivered: boolean; failure?: ActiveAgentNotesSendResult }

function notesFailure(
  result: Pick<StructuredPromptDeliveryResult, 'busy'>
): ActiveAgentNotesSendResult {
  return result.busy
    ? { status: 'not-ready', code: 'session-send-refused' }
    : { status: 'not-writable', code: 'session-send-refused' }
}

export function newAgentPromptOutcome(args: {
  delivery: Promise<
    Pick<StructuredPromptDeliveryResult, 'delivered'> & Partial<StructuredPromptDeliveryResult>
  >
}): Promise<NewAgentPromptOutcome> {
  return args.delivery.then(
    (result) =>
      result.delivered || result.inComposer || result.recipientOwned
        ? { delivered: true }
        : result.failureNotified || result.unconfirmed
          ? { delivered: false }
          : { delivered: false, failure: notesFailure(result) },
    () => ({ delivered: false })
  )
}

export function agentLaunchPromptOwnership(
  delivery: Promise<StructuredPromptDeliveryResult> | undefined
): boolean | Promise<boolean> {
  return delivery ? newAgentPromptOutcome({ delivery }).then((outcome) => outcome.delivered) : true
}

/** Whether a finished launch leaves nothing to send again. A message nobody confirmed counts: its chat
 *  shows it, and gives it back if the host never took it. */
export function agentLaunchPromptArrived(
  launch:
    | { promptDeliveryResult?: Promise<StructuredPromptDeliveryResult> }
    | { refused: StructuredPromptDeliveryResult }
    | null
): boolean | Promise<boolean> {
  if (!launch || 'refused' in launch) {
    return false
  }
  return launch.promptDeliveryResult
    ? launch.promptDeliveryResult.then(
        (result) =>
          result.unconfirmed === true || agentLaunchPromptOwnership(Promise.resolve(result)),
        () => false
      )
    : true
}
