import { DEFAULT_BOT_QUOTA_PAUSE_PERCENT, type Bot } from '../../shared/bot-types'
import { createCoalescingKeyedRunner } from '../../shared/concurrency/coalescing-keyed-runner'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { lowBotQuotaWindows, type QuotaWindow } from './bot-quota-reading'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { dropUnreadBotRequests } from '../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { botStartOptions } from './bot-start-options'

const providers = ['claude', 'codex'] as const

export function watchBotQuota(runtime: OrcaRuntimeService, rates: RateLimitService): () => void {
  const { accountUsage, accountWitness } = runtime.usageAccountSources
  const schedule = createCoalescingKeyedRunner<void>()
  const enabled = () =>
    runtime.bots.enabled() && !runtime.requireStore().getSettings().automaticAccountSwitching
  // A resume spends the rest of this low-quota episode; only a trusted recovery rearms it.
  const pausedAccounts = new Map<string, Map<string, QuotaWindow[]>>()
  let unsubscribe: (() => void) | undefined

  async function check(provider: (typeof providers)[number]): Promise<void> {
    const reading = rates.usageReading(provider)
    if (!unsubscribe || !reading || reading.provider !== provider) {
      return
    }
    const low = (bot: Bot, previous?: QuotaWindow[]) =>
      lowBotQuotaWindows(
        reading,
        botStartOptions(() => runtime.requireStore().getSettings(), bot, true).model,
        previous,
        bot.quotaPausePercent
      )
    const bots = runtime.bots
      .list()
      .filter(
        (bot) =>
          bot.agent === provider &&
          bot.quotaPauseEnabled !== false &&
          (pausedAccounts.has(bot.id) || (!bot.paused && low(bot)?.length))
      )
    if (!bots.length) {
      return
    }
    const witness = accountWitness(provider)
    const home = await runtime.resolveStructuredAgentAccountHome(provider)
    const account = (await accountUsage(provider, home))?.account
    if (account?.read() !== reading || accountWitness(provider) !== witness) {
      return
    }
    const key = JSON.stringify([provider, account.key])
    for (const bot of bots) {
      const accounts = pausedAccounts.get(bot.id)
      const previous = accounts?.get(key)
      if (accounts && previous) {
        if (account.read() !== reading || accountWitness(provider) !== witness) {
          continue
        }
        const windows = low(bot, previous)
        if (windows?.length) {
          accounts.set(key, [...new Set([...previous, ...windows])])
        } else if (windows) {
          accounts.delete(key)
          if (!accounts.size) {
            pausedAccounts.delete(bot.id)
          }
        }
        continue
      }
      if (bot.paused || !low(bot)?.length) {
        continue
      }
      let paused: QuotaWindow[] | undefined
      await runtime.bots.update(bot.id, (current) => {
        // Account, reading and bot can all change while this write waits in the bot queue.
        if (
          !unsubscribe ||
          !enabled() ||
          accountWitness(provider) !== witness ||
          account.read() !== reading ||
          current.paused ||
          current.agent !== provider ||
          current.quotaPauseEnabled === false
        ) {
          return null
        }
        paused = low(current)
        return paused?.length
          ? {
              paused: true,
              quotaPausedBelowPercent: current.quotaPausePercent ?? DEFAULT_BOT_QUOTA_PAUSE_PERCENT
            }
          : null
      })
      if (paused?.length) {
        const held = accounts ?? new Map<string, QuotaWindow[]>()
        held.set(key, paused)
        pausedAccounts.set(bot.id, held)
        await dropUnreadBotRequests(runtime, bot.id, 'paused')
      }
    }
  }

  function changed(): void {
    for (const provider of providers) {
      void schedule(provider, 'quota', () => check(provider)).catch((error: unknown) =>
        console.warn('[bots] Could not check quota or pause bot', provider, error)
      )
    }
  }

  function sync(): void {
    const bots = runtime.bots.list()
    const eligible = bots.filter(
      (bot) => bot.quotaPauseEnabled !== false && (bot.agent === 'claude' || bot.agent === 'codex')
    )
    const ids = new Set(eligible.map((bot) => bot.id))
    for (const id of pausedAccounts.keys()) {
      if (!ids.has(id)) {
        pausedAccounts.delete(id)
      }
    }
    if (enabled() && eligible.some((bot) => !bot.paused)) {
      if (!unsubscribe) {
        const stop = rates.onStateChange(changed)
        const stopUsage = rates.onUsageChange(changed)
        unsubscribe = () => {
          stop()
          stopUsage()
        }
      }
      changed()
    } else {
      unsubscribe?.()
      unsubscribe = undefined
    }
  }

  const stopBots = runtime.onBotsWritten(sync)
  const stopSettings = runtime.requireStore().onSettingsChanged?.(sync)
  sync()
  return () => {
    stopBots()
    stopSettings?.()
    unsubscribe?.()
    unsubscribe = undefined
  }
}
