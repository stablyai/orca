// A bot's sessions run for the bot, not for a tab: closing one's tab hides it and its agent keeps going.
import type { Bot } from '../../shared/bot-types'
import { botOfHomeWorkspace, botOfSessionRecord } from '../../shared/bots/bot-homes'
import { areHostBotsEnabled } from './bot-team-policy'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotController } from './bot-controller'

// Partial test hosts may omit deps; tab close already tolerates them.
type SessionLookup = {
  deps?: { store: Pick<StructuredAgentSessionHost['deps']['store'], 'getConversation'> }
}

export const MAX_RETIREMENT_ATTEMPTS = 5
export const RETIREMENT_WAIT_TIMEOUT_MS = 5_000
const pendingSessionRetirements = new Map<string, number>()
let retryTimer: ReturnType<typeof setTimeout> | null = null

export function waitBounded(promise: Promise<boolean>, timeoutMs: number): Promise<boolean> {
  if (timeoutMs <= 0) {
    return Promise.resolve(false)
  }
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs)
    timer.unref?.()
    void promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(false)
      }
    )
  })
}

function recordFailedRetirementAttempt(runtime: OrcaRuntimeService, sessionId: string): void {
  const attempts = (pendingSessionRetirements.get(sessionId) ?? 0) + 1
  if (attempts >= MAX_RETIREMENT_ATTEMPTS) {
    pendingSessionRetirements.delete(sessionId)
    return
  }
  pendingSessionRetirements.set(sessionId, attempts)
  if (retryTimer) {
    return
  }
  retryTimer = setTimeout(() => {
    retryTimer = null
    const ids = [...pendingSessionRetirements.keys()]
    void Promise.allSettled(ids.map((id) => retireSingleSession(runtime, id)))
  }, 1_000)
  retryTimer.unref?.()
}

async function retireSingleSession(
  runtime: OrcaRuntimeService,
  sessionId: string,
  waitTimeoutMs = RETIREMENT_WAIT_TIMEOUT_MS
): Promise<boolean> {
  const settled = await waitBounded(
    (async () => {
      const closed = await closeStructuredAgentSessionChild(sessionId, { runtime })
      if (closed.stopped) {
        return true
      }
      return closed.whenStartEnds ? closed.whenStartEnds.catch(() => false) : false
    })(),
    waitTimeoutMs
  )
  if (settled) {
    pendingSessionRetirements.delete(sessionId)
    return true
  }
  recordFailedRetirementAttempt(runtime, sessionId)
  return false
}

/** The bot that owns a session (by explicit `botId` or its home workspace); null for any other session. */
export function botOfSession<
  B extends Pick<Bot, 'folderWorkspaceId'> & Partial<Pick<Bot, 'id'>> = Bot
>(
  bots: { list: () => readonly B[] },
  sessionId: string,
  host: SessionLookup | null = getStructuredAgentSessionHost()
): B | null {
  return botOfSessionRecord(bots.list(), host?.deps?.store.getConversation(sessionId))
}

/** True when `sessionId` is the bot's own conversation (explicit `botId` or `chatSessionId`), not an un-owned worker in its Home. */
export function isDirectBotSession(
  bots: { list: () => readonly Pick<Bot, 'id' | 'chatSessionId'>[] },
  sessionId: string,
  host: SessionLookup | null = getStructuredAgentSessionHost()
): boolean {
  const list = bots.list()
  const record = host?.deps?.store.getConversation(sessionId)
  if (record?.botId !== undefined) {
    return list.some((bot) => bot.id === record.botId)
  }
  return list.some((bot) => bot.chatSessionId === sessionId)
}

/** Whether a session lives in a bot's home, where a closed tab leaves it running in the bot's Activity. */
export function runsForBot(
  bots: Pick<BotController, 'list'>,
  sessionId: string,
  host: SessionLookup | null = getStructuredAgentSessionHost()
): boolean {
  return botOfSession(bots, sessionId, host) !== null
}

/** Stops and removes tabs of external sessions explicitly owned by `botId` while preserving history. */
export async function retireDeletedBotSessions(
  runtime: OrcaRuntimeService,
  botId: string,
  options?: { waitTimeoutMs?: number }
): Promise<void> {
  if (!getStructuredAgentSessionHost() && runtime.ensureStructuredAgentSessionHost) {
    await runtime.ensureStructuredAgentSessionHost()
  }
  const records = getStructuredAgentSessionHost()?.deps.store.listRecords() ?? []
  const external = records.filter((record) => record.botId === botId)
  if (external.length === 0) {
    return
  }
  const results = await Promise.all(
    external.map((record) => retireSingleSession(runtime, record.sessionId, options?.waitTimeoutMs))
  )
  if (results.includes(false)) {
    throw new Error('bot_external_sessions_close_failed')
  }
}

/** Sweeps any persisted session whose explicit `botId` is no longer in `liveBots` (recovery after crash or deferred stop). */
export async function sweepOrphanedBotSessions(
  runtime: OrcaRuntimeService,
  liveBots: readonly Pick<Bot, 'id'>[]
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  const liveIds = new Set(liveBots.map((bot) => bot.id))
  const orphaned = host.deps.store
    .listRecords()
    .filter((record) => record.botId !== undefined && !liveIds.has(record.botId))
  await Promise.allSettled(orphaned.map((record) => retireSingleSession(runtime, record.sessionId)))
}

/** The bot whose home `workspaceId` is names every chat there; with bots off a home is a plain folder. */
export function homeBotName(
  store:
    | {
        getSettings?: () => Partial<Pick<GlobalSettings, 'botsEnabled'>>
        getBots?: () => readonly Pick<Bot, 'name' | 'folderWorkspaceId'>[]
      }
    | null
    | undefined,
  workspaceId: string
): string | null {
  return areHostBotsEnabled(store?.getSettings?.())
    ? (botOfHomeWorkspace(store?.getBots?.() ?? [], workspaceId)?.name ?? null)
    : null
}
