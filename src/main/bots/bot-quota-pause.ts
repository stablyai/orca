import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { dropUnreadBotRequests } from '../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import type { usageLimitAccountSources } from '../runtime/agent-session/installation/usage-limit-account-usage'
import { botQuotaAccountMatches } from './bot-quota-account'
import { botQuotaMeter, botQuotaIsLow } from './bot-quota-reading'
import type { Bot } from '../../shared/bot-types'
import { DEFAULT_BOT_QUOTA_PAUSE_PERCENT } from '../../shared/bots/bot-quota-pause-settings'
import { botStartOptions } from './bot-start-options'

export function watchBotQuota(
  runtime: OrcaRuntimeService,
  rates: Pick<
    RateLimitService,
    'usageReading' | 'onStateChange' | 'addUsageViewer' | 'antigravityUsageAccountMatches'
  >,
  sources: ReturnType<typeof usageLimitAccountSources>
): () => void {
  let watching: (() => void) | undefined
  let pending = false
  let running = false

  const target = (bot: Bot) => ({
    agent: bot.agent,
    quotaPauseEnabled: bot.quotaPauseEnabled,
    quotaPausePercent: bot.quotaPausePercent,
    model: botStartOptions(() => runtime.requireStore().getSettings(), bot, true).model
  })

  async function apply(): Promise<void> {
    const accounts = new Map<
      string,
      { reading: NonNullable<ReturnType<typeof rates.usageReading>>; matches: boolean }
    >()
    for (const bot of runtime.bots.list()) {
      const launch = target(bot)
      const meter = botQuotaMeter(launch)
      const reading = meter && rates.usageReading(meter)
      if (
        !watching ||
        bot.paused ||
        !meter ||
        !reading ||
        !botQuotaIsLow(launch, reading, Date.now())
      ) {
        continue
      }
      const witness = sources.accountWitness(bot.agent)
      const key = JSON.stringify([
        bot.agent,
        bot.agent === 'claude' ? bot.folder : null,
        launch.model,
        witness
      ])
      try {
        const cached = accounts.get(key)
        const matches =
          cached?.reading === reading
            ? cached.matches
            : await botQuotaAccountMatches(runtime, sources, rates, bot, reading, launch.model)
        accounts.set(key, { reading, matches })
        if (!matches) {
          continue
        }
        let paused = false
        await runtime.bots.update(bot.id, (current) => {
          if (
            !watching ||
            current.paused ||
            current.agent !== bot.agent ||
            target(current).model !== launch.model ||
            sources.accountWitness(current.agent) !== witness ||
            rates.usageReading(meter) !== reading ||
            !botQuotaIsLow(target(current), reading, Date.now())
          ) {
            return null
          }
          paused = true
          return {
            paused: true,
            quotaPauseCause: {
              at: Date.now(),
              percent: current.quotaPausePercent ?? DEFAULT_BOT_QUOTA_PAUSE_PERCENT
            }
          }
        })
        if (paused) {
          await dropUnreadBotRequests(runtime, bot.id, 'paused')
        }
      } catch {
        console.warn('[bots] Could not check quota or pause bot', bot.id)
      }
    }
  }

  async function changed(): Promise<void> {
    pending = true
    if (running) {
      return
    }
    running = true
    try {
      while (pending && watching) {
        pending = false
        await apply()
      }
    } finally {
      running = false
    }
  }

  function sync(): void {
    const needed =
      runtime.bots.enabled() &&
      runtime.bots.list().some((bot) => !bot.paused && botQuotaMeter(target(bot)))
    if (needed) {
      if (!watching) {
        const release = rates.addUsageViewer()
        const unsubscribe = rates.onStateChange(() => void changed())
        watching = () => {
          unsubscribe()
          release()
        }
      }
      void changed()
    } else {
      watching?.()
      watching = undefined
    }
  }

  const botsChanged = runtime.onBotsWritten(sync)
  const settingsChanged = runtime.requireStore().onSettingsChanged?.(sync)
  sync()
  return () => {
    botsChanged()
    settingsChanged?.()
    watching?.()
    watching = undefined
  }
}
