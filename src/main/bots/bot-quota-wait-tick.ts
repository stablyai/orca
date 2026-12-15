import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  observeQuotaWait,
  pendingQuotaWaits,
  undeliveredQuotaWakes
} from '../runtime/orchestration/db/bot-requests/bot-quota-waits'
import { readBotQuotaSample, usesGeminiQuota, botCanTakeQuotaHandoff } from './bot-quota-reading'

const checking = new WeakSet<OrcaRuntimeService>()
const nextProbe = new WeakMap<OrcaRuntimeService, number>()

export async function tickBotQuotaWaits(
  runtime: OrcaRuntimeService,
  now = Date.now()
): Promise<void> {
  if (checking.has(runtime) || now < (nextProbe.get(runtime) ?? 0)) {
    return
  }
  checking.add(runtime)
  try {
    nextProbe.set(runtime, now + 5 * 60_000)
    const db = runtime.getExistingOrchestrationDb()
    if (!db) {
      return
    }
    db.db.prepare('DELETE FROM bot_quota_waits WHERE expires < ?').run(now - 30 * 24 * 60 * 60_000)
    const waits = pendingQuotaWaits(db)
    const unnudged = undeliveredQuotaWakes(db, now)
    if (!waits.length && !unnudged.length) {
      return
    }
    for (const caller of unnudged) {
      runtime.notifyMessageArrived(caller, 'handoff')
    }
    const sample = waits.some((w) => w.expires > now)
      ? await readBotQuotaSample(runtime).catch(() => null)
      : null
    for (const wait of waits) {
      const bot = runtime.bots.list().find((bot) => bot.id === wait.bot)
      const matches =
        sample &&
        bot &&
        wait.expires > now &&
        (await usesGeminiQuota(runtime, bot).catch(() => false)) &&
        (!sample.available ||
          wait.phase !== 'limited' ||
          (await botCanTakeQuotaHandoff(runtime, bot).catch(() => false)))
      const wake = observeQuotaWait(db, wait, matches ? sample : null, Date.now())
      if (wake) {
        runtime.notifyMessageArrived(wake.to_handle, wake.type)
      }
    }
  } finally {
    checking.delete(runtime)
  }
}
