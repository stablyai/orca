import { createHash } from 'node:crypto'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { getAntigravityAccountService } from '../antigravity/native-account-host'
import { readAntigravityUsageSnapshot } from '../antigravity/native-account-usage-reading'
import { savedChatAuthUsesAgyLogin } from '../antigravity/antigravity-chat-route'
import { agyQuotaGroup, agyRecordResumeCursor } from '../antigravity/agy-quota-group'
import { readAgyConversationBackend } from '../antigravity/agy-conversation-backend'
import { requireStructuredHost } from './bot-chat-session'
import type { Bot } from '../../shared/bot-types'
import { botTurns } from './bot-automation-sessions'

const host = { runtime: 'host', wslDistro: null } as const

/** Keep only a private binding to the prompt-free login which the bot's next launch will use. */
async function loginKey(runtime: OrcaRuntimeService): Promise<string | null> {
  const auth = runtime.requireStore().getSettings().antigravityChatAuth
  if (!savedChatAuthUsesAgyLogin(auth)) {
    return null
  }
  const service = await getAntigravityAccountService(host)
  return (
    (await service.runPromptFreeUsageOp(async (deps, persist) => {
      const { login, accounts } = await readAntigravityUsageSnapshot(deps, host, persist)
      if (!login || accounts.some((a) => a.selected && a.accountId !== login.accountId)) {
        return null
      }
      const key =
        login.accountId ??
        (login.kind === 'credential'
          ? (login.credential.identity?.subject ?? login.credential.refreshToken)
          : login.oauthGrant)
      return key
        ? createHash('sha256')
            .update(
              JSON.stringify([auth?.method ?? 'oauth-personal', login.kind, login.accountId, key])
            )
            .digest('hex')
        : null
    })) ?? null
  )
}

export type BotQuotaSample = {
  account: string
  at: number
  spent: boolean
  available: boolean
}

export function geminiQuotaSample(
  account: string,
  reading: ProviderRateLimits | null
): BotQuotaSample | null {
  if (reading?.provider !== 'antigravity' || reading.status !== 'ok' || reading.error) {
    return null
  }
  const group = reading.buckets?.filter((bucket) => bucket.id?.startsWith('gemini-')) ?? []
  const windows = group.filter(
    (bucket) => bucket.id === 'gemini-5h' && bucket.windowMinutes === 300
  )
  const fiveHour = windows.length === 1 ? windows[0] : undefined
  if (fiveHour?.exhausted === undefined) {
    return null
  }
  return {
    account,
    at: reading.updatedAt,
    spent: fiveHour.exhausted,
    available: group.every((bucket) => bucket.exhausted === false)
  }
}

export async function readBotQuotaSample(
  runtime: OrcaRuntimeService
): Promise<BotQuotaSample | null> {
  const service = runtime.getUsageRateLimits()
  if (!service) {
    return null
  }
  const before = await loginKey(runtime)
  if (!before) {
    return null
  }
  const started = Date.now()
  const read = await service.readAntigravityUsageForTarget(host)
  if (
    read.switched ||
    !read.reading ||
    read.reading.updatedAt < started ||
    (await loginKey(runtime)) !== before
  ) {
    return null
  }
  return geminiQuotaSample(before, read.reading)
}

/** The existing Home Chat finishes its admitted turn or scheduled continuation first. */
export async function botCanTakeQuotaHandoff(
  runtime: OrcaRuntimeService,
  bot: Bot
): Promise<boolean> {
  if (!bot.chatSessionId) {
    return true
  }
  const host = await requireStructuredHost(runtime)
  const scheduled = (await host.readUsageLimitContinue(bot.chatSessionId))?.state === 'scheduled'
  return !scheduled && !botTurns.running(bot.chatSessionId)
}

export async function usesGeminiQuota(runtime: OrcaRuntimeService, bot: Bot): Promise<boolean> {
  if (bot.paused || bot.agent !== 'antigravity') {
    return false
  }
  const configured = bot.launch?.model
  const deps = bot.chatSessionId ? (await requireStructuredHost(runtime)).deps : null
  const record = bot.chatSessionId && deps ? deps.store.getRecord(bot.chatSessionId) : null
  if (
    record &&
    (record.provider !== 'antigravity' ||
      record.location.executionHostId !== bot.hostId ||
      record.location.wslDistro ||
      (record.options?.model && agyQuotaGroup(record.options.model) !== 'gemini'))
  ) {
    return false
  }
  const launched = record?.launchedAccount?.accountId
  if (record && launched) {
    const accounts = deps?.usageLimitAutoContinue
    const recorded = accounts?.normalizeHitAccountId?.(record.provider, launched) ?? launched
    if (recorded !== accounts?.launchAccountId?.(record)) {
      return false
    }
  }
  const backend = readAgyConversationBackend(agyRecordResumeCursor(record) ?? undefined)
  if (backend && backend.auth !== 'agy-login') {
    return false
  }
  const liveGroup = agyQuotaGroup(backend?.model)
  if (liveGroup !== 'all') {
    return liveGroup === 'gemini' && (!configured || agyQuotaGroup(configured) === 'gemini')
  }
  return agyQuotaGroup(record?.options?.model ?? configured) === 'gemini'
}
