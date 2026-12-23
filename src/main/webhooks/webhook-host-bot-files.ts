import type { Bot } from '../../shared/bot-types'
import type { Store } from '../persistence/loading-store/store'
import {
  botRequiresDaybreak,
  splitBotsByOlderBuildSupport
} from '../../shared/bots/bot-older-build-support'
import type { HookFilesByBot, HookPartition } from './webhook-host-newer-agent-hooks'
import type { WebhookHostLedger } from './webhook-host-ledger'
import { webhookRetryDelayMs } from './webhook-call-outcomes'

function hookPartition(bot: Bot): HookPartition {
  if (botRequiresDaybreak(bot)) {
    return 'daybreak'
  }
  return splitBotsByOlderBuildSupport([bot]).newer.length > 0 ? 'newer' : 'legacy'
}

/** Older hosts delete a registration they can read if they cannot also read its bot. */
export function webhookBotFiles(
  store: Pick<Store, 'getBots' | 'beforeBotUpdate' | 'flushPendingOrThrowAsync'>
): { current: HookFilesByBot; protect: (ledger: WebhookHostLedger) => () => void } {
  type Transfer = { retry?: NodeJS.Timeout }
  const hidden = new Map<string, Transfer>()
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
    async function prepare(id: string, destination: HookPartition): Promise<() => Promise<void>> {
      // A quick re-enable must not release an earlier opt-out before it is durable.
      const prior = hidden.get(id)
      if (prior) {
        await store.flushPendingOrThrowAsync({ trackedOnly: true })
        clearTimeout(prior.retry)
      }
      const ticket: Transfer = {}
      let failures = 0
      hidden.set(id, ticket)
      try {
        // Check the return path now. The older host may read it only after the profile commits.
        await ledger.moveBotHooks(id, destination, destination !== 'daybreak')
      } catch (error) {
        if (prior) {
          // A refused edit must not cancel an earlier committed handoff.
          await finish()
        } else if (!stopped && hidden.get(id) === ticket) {
          hidden.delete(id)
          ledger.refile()
        }
        throw error
      }
      async function finish(): Promise<void> {
        if (stopped || hidden.get(id) !== ticket) {
          return
        }
        const saved = store.getBots().find((bot) => bot.id === id)
        if (saved && !botRequiresDaybreak(saved)) {
          try {
            await ledger.moveBotHooks(id, hookPartition(saved))
          } catch {
            // The profile is durable. Keep its notifications and retry only the handoff.
            if (!stopped && hidden.get(id) === ticket) {
              if (failures === 0) {
                console.warn('[webhooks] retrying a protected registration transfer')
              }
              ticket.retry = setTimeout(() => void finish(), webhookRetryDelayMs(failures++, null))
              ticket.retry.unref?.()
            }
            return
          }
        }
        if (!stopped && hidden.get(id) === ticket) {
          hidden.delete(id)
          ledger.refile()
        }
      }
      return finish
    }
    const detach = store.beforeBotUpdate((previous, next) => {
      const enabling = botRequiresDaybreak(next)
      if (enabling === botRequiresDaybreak(previous) && !hidden.has(next.id)) {
        return undefined
      }
      return prepare(next.id, hookPartition(next))
    })
    return () => {
      stopped = true
      for (const ticket of hidden.values()) {
        clearTimeout(ticket.retry)
      }
      detach()
    }
  }
  return { current, protect }
}
