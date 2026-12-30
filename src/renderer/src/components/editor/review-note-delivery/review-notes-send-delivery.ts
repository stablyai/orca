import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  activeAgentNotesSendFailureMessage,
  type ActiveAgentNotesSendResult
} from '@/lib/agent-session/messaging/terminal/active-agent-note-send-result'

const LATE_CROSS_WINDOW_SETTLE_WAIT_MS = 60_000

function waitForLateCrossWindowSendSettlement(
  deliveryId: string
): Promise<ReviewNotesSendOutcome | null> | null {
  const subscribe =
    typeof window !== 'undefined' ? window.api?.ownership?.onSendNotesSettled : undefined
  if (!subscribe) {
    return null
  }
  return new Promise<ReviewNotesSendOutcome | null>((resolve) => {
    let settled = false
    const finish = (result: ReviewNotesSendOutcome | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      unsub()
      resolve(result)
    }
    const timer = setTimeout(() => finish(null), LATE_CROSS_WINDOW_SETTLE_WAIT_MS)
    const unsub = subscribe((notice) => {
      if (notice.deliveryId === deliveryId) {
        finish(notice.result)
      }
    })
  })
}

export type ReviewNotesSendOutcome = {
  status: ActiveAgentNotesSendResult['status']
  code?: string
  disabledReason?: string
  deliveryId?: string
}

export function executeReviewNotesSend(params: {
  send: () => Promise<ReviewNotesSendOutcome>
  onSent: () => void
  onPromptHandedOff?: (delivered: Promise<unknown>) => void
  onUnconfirmed?: (toastId?: string | number) => void
  labels: { sending: string; sent: string }
  options?: { explicitTarget?: boolean; structured?: boolean }
}): void {
  const { send, onSent, onPromptHandedOff, onUnconfirmed, labels, options = {} } = params
  // Settle the loading toast in place: immediate sends can resolve before Sonner mounts, racing a separate dismissal.
  const pending = toast.loading(labels.sending)

  /** Only a complete delivery clears the notes; one missing screenshots keeps them for a retry. */
  const settleDelivered = (result: ReviewNotesSendOutcome): boolean => {
    if (result.status === 'sent') {
      onSent()
      toast.success(labels.sent, { id: pending })
      return true
    }
    if (result.status === 'sent-without-all-images') {
      toast.warning(
        result.code === 'host-image-upload-unsupported'
          ? translate(
              'components.agentNotes.sentWithoutImagesHostUnsupported',
              'Notes sent, but this host does not support screenshot uploads yet. Your notes were kept.'
            )
          : translate(
              'components.agentNotes.sentWithoutAllImages',
              'Notes sent, but some screenshots could not be attached. Your notes were kept so you can retry.'
            ),
        { id: pending }
      )
      return true
    }
    return false
  }

  const sending = Promise.resolve()
    .then(send)
    .then((result): Promise<void> | undefined => {
      if (settleDelivered(result)) {
        return undefined
      }

      if (result.status === 'unconfirmed' && result.deliveryId) {
        const notifyUnconfirmed = (): void => {
          if (options.structured) {
            const notify = onUnconfirmed ?? toast.dismiss
            notify(pending)
          } else {
            toast.info(
              activeAgentNotesSendFailureMessage(result.status, {
                explicitTarget: options.explicitTarget,
                code: result.code
              }),
              { id: pending }
            )
          }
        }
        const late = waitForLateCrossWindowSendSettlement(result.deliveryId)
        if (late) {
          // Defer unconfirmed callbacks until late settlement finishes so callers like video-note sends do not latch unconfirmed before a late delivery arrives.
          return late.then((outcome) => {
            if (!outcome || !settleDelivered(outcome)) {
              notifyUnconfirmed()
            }
          })
        }
        notifyUnconfirmed()
        return undefined
      }

      if (options.structured && result.status === 'unconfirmed') {
        const notify = onUnconfirmed ?? toast.dismiss
        notify(pending)
        return undefined
      }

      // Use a typed toast update; toast.message preserves the loading spinner.
      toast.info(
        result.disabledReason ??
          activeAgentNotesSendFailureMessage(result.status, {
            explicitTarget: options.explicitTarget,
            code: result.code
          }),
        { id: pending }
      )
      return undefined
    })
    .catch(() => {
      console.error('Failed to send notes:', { code: 'runtime-unverifiable' })
      toast.error(
        activeAgentNotesSendFailureMessage('status-unavailable', {
          explicitTarget: options.explicitTarget,
          code: 'runtime-unverifiable'
        }),
        { id: pending }
      )
    })
  onPromptHandedOff?.(sending)
}
