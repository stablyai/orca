import type { Store } from '../persistence/loading-store/store'
import {
  botRequiresDaybreak,
  splitBotsByOlderBuildSupport
} from '../../shared/bots/bot-older-build-support'
import type { HookFilesByBot } from './webhook-host-newer-agent-hooks'
import type { WebhookHostLedger } from './webhook-host-ledger'

/** Older hosts delete a registration they can read if they cannot also read its bot. */
export function webhookBotFiles(
  store: Pick<Store, 'getBots' | 'beforeBotUpdate' | 'flushPendingOrThrowAsync'>
): { current: HookFilesByBot; protect: (ledger: WebhookHostLedger) => () => void } {
  const hidden = new Map<string, symbol>()
  const current: HookFilesByBot = () => {
    const files = new Map<string, 'newer' | 'daybreak'>()
    for (const bot of splitBotsByOlderBuildSupport(store.getBots()).newer) {
      files.set(bot.id, botRequiresDaybreak(bot) ? 'daybreak' : 'newer')
    }
    for (const id of hidden.keys()) {
      files.set(id, 'daybreak')
    }
    return files
  }

  function protect(ledger: WebhookHostLedger) {
    let stopped = false
    async function prepare(id: string, enabling: boolean): Promise<() => void> {
      // Keep concurrent hook writes in the protected file throughout both transitions.
      // A quick re-enable must not release an earlier opt-out before it is durable.
      if (hidden.has(id)) {
        await store.flushPendingOrThrowAsync({ trackedOnly: true })
      }
      const ticket = Symbol()
      hidden.set(id, ticket)
      function release() {
        if (!stopped && hidden.get(id) === ticket) {
          hidden.delete(id)
          ledger.refile()
        }
      }
      if (enabling) {
        try {
          await ledger.protectDaybreak(id)
        } catch (error) {
          release()
          throw error
        }
        return release
      }
      // On opt-out the order reverses. A failed flush leaves hooks hidden until recovery.
      return () => {
        if (!stopped) {
          void store.flushPendingOrThrowAsync({ trackedOnly: true }).then(release, () => {
            console.warn('[webhooks] keeping registrations protected after a failed profile save')
          })
        }
      }
    }
    const detach = store.beforeBotUpdate((previous, next) => {
      const enabling = botRequiresDaybreak(next)
      return enabling === botRequiresDaybreak(previous) ? undefined : prepare(next.id, enabling)
    })
    return () => {
      stopped = true
      detach()
    }
  }
  return { current, protect }
}
