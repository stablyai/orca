// The owner's one-click hook actions, shared by the card and the Webhooks row.
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WebhookSummary } from '../../../../../shared/rpc-contract/webhooks-params'
import { notifyWebhooksChanged } from './use-webhook-data'
import { webhookErrorMessage } from './webhook-copy'
import { callWebhookHost, newWebhookOperationId, webhookErrorCode } from './webhook-host-client'

// Sample calls still unanswered: a replaced setup card must not let a second run start.
const sendingSamples = new Map<string, Promise<void>>()

export type WebhookActions = {
  busy: boolean
  /** A sample of this hook is unanswered, from any view: it holds Send only. */
  sampling: boolean
  sendSample: () => void
  setPaused: (paused: boolean) => void
  remove: () => void
}

export function useWebhookActions(
  target: RuntimeClientTarget,
  summary: WebhookSummary,
  botName: string
): WebhookActions {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const { hookId } = summary
  const [busy, setBusy] = useState(false)
  const [sampling, setSampling] = useState(() => sendingSamples.has(hookId))

  // Follows this hook's sample until it is answered; it may have been since the last render.
  const waitForSample = useCallback((): boolean => {
    const sending = sendingSamples.get(hookId)
    setSampling(sending !== undefined)
    void sending?.then(() => setSampling(false))
    return sending !== undefined
  }, [hookId])
  useEffect(() => {
    waitForSample()
  }, [waitForSample])

  /** Never rejects: the call's outcome is said in a toast. */
  const report = async (call: () => Promise<unknown>, done: string): Promise<void> => {
    try {
      await call()
      notifyWebhooksChanged()
      toast.success(done)
    } catch (error) {
      toast.error(webhookErrorMessage(webhookErrorCode(error), botName, target))
    }
  }
  const run = async (call: () => Promise<unknown>, done: string): Promise<void> => {
    setBusy(true)
    await report(call, done)
    setBusy(false)
  }

  return {
    busy,
    sampling,
    sendSample: () => {
      if (waitForSample()) {
        return
      }
      // Released when the host answers or the call fails. A remote call times out; a local one
      // waits for this app's own main process.
      const sending = report(
        () =>
          callWebhookHost(target, 'webhooks.sample', {
            hookId,
            operationId: newWebhookOperationId()
          }),
        t('bots.webhooks.sample.sent', 'Sample call sent')
      ).finally(() => sendingSamples.delete(hookId))
      sendingSamples.set(hookId, sending)
      waitForSample()
    },
    setPaused: (paused) =>
      void run(
        () => callWebhookHost(target, 'webhooks.pause', { hookId, paused }),
        paused
          ? t('bots.webhooks.paused', 'Webhook paused')
          : t('bots.webhooks.resumed', 'Webhook resumed')
      ),
    remove: () =>
      void confirm({
        ...(summary.deletesAutomation
          ? {
              title: t(
                'bots.webhooks.delete.withAutomation.title',
                'Delete “{{automation}}” and its webhook?',
                { automation: summary.automationName }
              ),
              description: t(
                'bots.webhooks.delete.withAutomation.note',
                "Nothing else starts this automation, so it's deleted with its run history. The webhook's URL stops working, and calls still waiting are cancelled."
              ),
              confirmLabel: t('bots.webhooks.delete.withAutomation.confirm', 'Delete both')
            }
          : {
              title: t('bots.webhooks.delete.title', 'Delete the webhook for “{{automation}}”?', {
                automation: summary.automationName
              }),
              description: t(
                'bots.webhooks.delete.note',
                'Its URL stops working, and calls still waiting are cancelled. A new webhook gets a new URL.'
              ),
              confirmLabel: t('bots.webhooks.delete.confirm', 'Delete webhook')
            }),
        confirmVariant: 'destructive'
      }).then((confirmed) =>
        confirmed
          ? run(
              () => callWebhookHost(target, 'webhooks.delete', { hookId }),
              t('bots.webhooks.delete.done', 'Webhook deleted')
            )
          : undefined
      )
  }
}
