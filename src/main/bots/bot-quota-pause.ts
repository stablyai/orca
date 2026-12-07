import type { Bot } from '../../shared/bot-types'
import { createCoalescingKeyedRunner } from '../../shared/concurrency/coalescing-keyed-runner'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { botQuotaBelowThreshold } from './bot-quota-reading'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { dropUnreadBotRequests } from '../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { botStartOptions } from './bot-start-options'

const providers = ['claude', 'codex'] as const

export function watchBotQuota(runtime: OrcaRuntimeService, rates: RateLimitService): () => void {
  const { accountUsage, accountWitness } = runtime.usageAccountSources
  const schedule = createCoalescingKeyedRunner<void>()
  const enabled = () =>
    runtime.bots.enabled() && !runtime.requireStore().getSettings().automaticAccountSwitching
  let unsubscribe: (() => void) | undefined

  async function check(provider: (typeof providers)[number]): Promise<void> {
    const reading = rates.usageReading(provider)
    if (!unsubscribe || !reading || reading.provider !== provider) {
      return
    }
    const low = (bot: Bot) =>
      !bot.paused &&
      bot.agent === provider &&
      botQuotaBelowThreshold(
        reading,
        botStartOptions(() => runtime.requireStore().getSettings(), bot, true).model
      )
    const bots = runtime.bots.list().filter(low)
    if (!bots.length) {
      return
    }
    const witness = accountWitness(provider)
    const home = await runtime.resolveStructuredAgentAccountHome(provider)
    const account = (await accountUsage(provider, home))?.account
    if (account?.read() !== reading) {
      return
    }
    for (const bot of bots) {
      let paused = false
      await runtime.bots.update(bot.id, (current) => {
        // Account, reading and bot can all change while this write waits in the bot queue.
        if (
          !unsubscribe ||
          !enabled() ||
          accountWitness(provider) !== witness ||
          account.read() !== reading ||
          !low(current)
        ) {
          return null
        }
        paused = true
        return { paused: true }
      })
      if (paused) {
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
    if (
      enabled() &&
      runtime.bots
        .list()
        .some((bot) => !bot.paused && (bot.agent === 'claude' || bot.agent === 'codex'))
    ) {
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
