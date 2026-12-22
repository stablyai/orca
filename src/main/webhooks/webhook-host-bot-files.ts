import type { Bot } from '../../shared/bot-types'
import type { Store } from '../persistence/loading-store/store'
import {
  botRequiresDaybreak,
  splitBotsByOlderBuildSupport
} from '../../shared/bots/bot-older-build-support'
import type { HookFilesByBot, HookPartition } from './webhook-host-newer-agent-hooks'
import type { WebhookHostLedger } from './webhook-host-ledger'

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
    async function prepare(id: string, destination: HookPartition): Promise<() => Promise<void>> {
      // A quick re-enable must not release an earlier opt-out before it is durable.
      if (hidden.has(id)) {
        await store.flushPendingOrThrowAsync({ trackedOnly: true })
      }
      const ticket = Symbol()
      hidden.set(id, ticket)
      try {
        // Check the return path now. The older host may read it only after the profile commits.
        await ledger.moveBotHooks(id, destination, destination !== 'daybreak')
      } catch (error) {
        if (!stopped && hidden.get(id) === ticket) {
          hidden.delete(id)
          ledger.refile()
        }
        throw error
      }
      return async () => {
        if (stopped || hidden.get(id) !== ticket) {
          return
        }
        const saved = store.getBots().find((bot) => bot.id === id)
        if (saved && !botRequiresDaybreak(saved)) {
          // Keep the ticket on failure so a subsequent edit can retry the transfer.
          await ledger.moveBotHooks(id, hookPartition(saved))
        }
        if (!stopped && hidden.get(id) === ticket) {
          hidden.delete(id)
          ledger.refile()
        }
      }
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
      detach()
    }
  }
  return { current, protect }
}
