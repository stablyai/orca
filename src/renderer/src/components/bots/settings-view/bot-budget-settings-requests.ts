import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { botBudgetDay, parseBotBudgetUsd } from '../../../../../shared/bots/bot-budget-calendar'
import type { BotDailyBudgetStatus } from '../../../../../shared/bots/bot-daily-budget'

export type BotBudgetPolicyDraft = {
  enabled: boolean
  limitUsd: string
  timezone: string
  expectedRevision: number
}

export type BotBudgetPolicyWriter = (policy: BotBudgetPolicyDraft) => Promise<void>

export async function readBotBudgetSettings(
  bot: BotRef
): Promise<{ ok: true; status: BotDailyBudgetStatus } | { ok: false }> {
  try {
    const status = await callBotRpc<BotDailyBudgetStatus>(bot, 'bots.budget', { botId: bot.id })
    return { ok: true, status }
  } catch {
    return { ok: false }
  }
}

export function validateBotBudgetDraft(
  limitUsd: string,
  timezone: string
): 'limit' | 'timezone' | null {
  try {
    parseBotBudgetUsd(limitUsd.trim())
  } catch {
    return 'limit'
  }
  try {
    botBudgetDay(Date.now(), timezone.trim())
  } catch {
    return 'timezone'
  }
  return null
}

export async function saveBotBudgetDraft(
  write: BotBudgetPolicyWriter,
  policy: BotBudgetPolicyDraft
): Promise<{ ok: true } | { ok: false; error: unknown }> {
  try {
    await write(policy)
    return { ok: true }
  } catch (error) {
    return { ok: false, error }
  }
}
