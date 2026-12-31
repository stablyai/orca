import { toast } from 'sonner'
import {
  activeAgentNotesSendFailureMessage,
  type ActiveAgentNotesSendResult
} from '@/lib/agent-session/messaging/terminal/active-agent-note-send-result'

const LATE_CROSS_WINDOW_SETTLE_WAIT_MS = 60_000

function waitForLateCrossWindowSendSettlement(
  deliveryId: string
): Promise<{ delivered: boolean }> | null {
  const subscribe =
    typeof window !== 'undefined' ? window.api?.ownership?.onSendNotesSettled : undefined
  if (!subscribe) {
    return null
  }
  return new Promise<{ delivered: boolean }>((resolve) => {
    let settled = false
    const finish = (delivered: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      unsub()
      resolve({ delivered })
    }
    const timer = setTimeout(() => finish(false), LATE_CROSS_WINDOW_SETTLE_WAIT_MS)
    const unsub = subscribe((notice) => {
      if (notice.deliveryId === deliveryId) {
        finish(notice.result.status === 'sent')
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

  const sending = Promise.resolve()
    .then(send)
    .then((result): Promise<void> | undefined => {
      if (result.status === 'sent') {
        onSent()
        toast.success(labels.sent, { id: pending })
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
            if (outcome.delivered) {
              onSent()
              toast.success(labels.sent, { id: pending })
              return
            }
            notifyUnconfirmed()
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
