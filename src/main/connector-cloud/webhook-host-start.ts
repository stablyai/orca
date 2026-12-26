import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { WebhookHostService } from '../webhooks/webhook-host-service'

/** Gives the host its webhooks, starts them and keeps them on each change; returns their stop. */
export function startHostWebhooks(
  runtime: Pick<OrcaRuntimeService, 'setWebhooks' | 'onClientEvent' | 'onBotsWritten'>,
  webhooks: WebhookHostService,
  composio: { soon: () => void } | null
): () => void {
  runtime.setWebhooks(webhooks)
  runtime.onClientEvent(
    (event) => {
      if (event.type === 'automationsChanged' || event.type === 'reposChanged') {
        webhooks.changed()
      }
      // A deleted bot, hook or automation leaves Composio triggers to remove.
      if (event.type === 'automationsChanged') {
        composio?.soon()
      }
    },
    { consumesTerminalSideEffects: false }
  )
  runtime.onBotsWritten(() => webhooks.botsWritten())
  void webhooks.start()
  return () => webhooks.stop()
}
