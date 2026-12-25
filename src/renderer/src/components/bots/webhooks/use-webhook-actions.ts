// The owner's one-click hook actions, shared by the card and the Webhooks row.
import { useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WebhookSummary } from '../../../../../shared/rpc-contract/webhooks-params'
import { notifyWebhooksChanged } from './use-webhook-data'
import { webhookErrorMessage } from './webhook-copy'
import { callWebhookHost, newWebhookOperationId, webhookErrorCode } from './webhook-host-client'

// Hooks whose sample call is unanswered, kept once for every view: a view holds no copy of its own.
const sendingSamples = new Set<string>()
const sampleListeners = new Set<() => void>()

function subscribeToSamples(listener: () => void): () => void {
  sampleListeners.add(listener)
  return () => sampleListeners.delete(listener)
}

function setSampleSending(hookId: string, sending: boolean): void {
  if (sending) {
    sendingSamples.add(hookId)
  } else {
    sendingSamples.delete(hookId)
  }
  sampleListeners.forEach((listener) => listener())
}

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
  const sampling = useSyncExternalStore(subscribeToSamples, () => sendingSamples.has(hookId))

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
      // Read from the store, not `sampling`: a second click can land before the next render.
      if (sendingSamples.has(hookId)) {
        return
      }
      setSampleSending(hookId, true)
      // Released when the host answers or the call fails. A remote call times out; a local one
      // waits for this app's own main process.
      void report(
        () =>
          callWebhookHost(target, 'webhooks.sample', {
            hookId,
            operationId: newWebhookOperationId()
          }),
        t('bots.webhooks.sample.sent', 'Sample call sent')
      ).finally(() => setSampleSending(hookId, false))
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
