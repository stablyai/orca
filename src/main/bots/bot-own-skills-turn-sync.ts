// Coordinates session-level own-skill linking (launch + Windows Antigravity mid-chat turn sync).
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { Bot, BotAgent } from '../../shared/bot-types'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botHomeFolder } from './bot-home'
import { linkBotOwnSkills } from './bot-own-skills'
import { botSessionAgent } from './bot-preamble'

type TrackedRecord = Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'location'>

const MAX_SYNC_WAIT_MS = 2_000
const MAX_CONCURRENT_SYNC_BOTS = 4
let activeSyncBots = 0
const syncWaiters: (() => void)[] = []

async function runWithSyncSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeSyncBots >= MAX_CONCURRENT_SYNC_BOTS || syncWaiters.length > 0) {
    await new Promise<void>((resolve) => syncWaiters.push(resolve))
  } else {
    activeSyncBots += 1
  }
  try {
    return await task()
  } finally {
    const next = syncWaiters.shift()
    if (next) {
      next()
    } else {
      activeSyncBots -= 1
    }
  }
}

function waitWithTimeout(
  promise: Promise<void>,
  waitMs: number,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, waitMs)
    timer.unref?.()
    signal?.addEventListener('abort', finish, { once: true })
    void promise.then(finish, finish)
  })
}

export function createBotOwnSkillsTurnSync(deps: {
  botById: (botId: string) => Bot | undefined
  botOfRecord: (record: Pick<AgentSessionRecord, 'location'>) => Bot | null
  isReadOnlySession: (sessionId: string) => boolean
  scrubToolSecrets?: (bot: Bot, agent?: BotAgent) => Promise<void>
  platform: NodeJS.Platform
  waitMs?: number
}) {
  const waitMs = deps.waitMs ?? MAX_SYNC_WAIT_MS
  const sessionProviders = new BoundedMap<string, { botId: string; provider: string }>({
    maxEntries: 2_000
  })
  const dirtySessions = new BoundedMap<string, true>({ maxEntries: 2_000 })
  const inFlightByBot = new Map<string, Promise<void>>()

  const noteSession = (record: TrackedRecord): Bot | null => {
    const bot = deps.botOfRecord(record)
    if (bot) {
      sessionProviders.set(record.sessionId, { botId: bot.id, provider: record.provider })
    }
    return bot
  }

  const copyModeBotOf = (sessionId: string): Bot | null => {
    if (deps.platform !== 'win32' || deps.isReadOnlySession(sessionId)) {
      return null
    }
    const liveRecord = readAgentSessionRecordStore()?.getRecord(sessionId)
    const tracked = sessionProviders.get(sessionId)
    const bot = liveRecord
      ? deps.botOfRecord(liveRecord)
      : (tracked && deps.botById(tracked.botId)) || null
    if (!bot) {
      return null
    }
    const agent = botSessionAgent(bot.agent, liveRecord?.provider ?? tracked?.provider)
    return bot.agent === 'antigravity' || agent === 'antigravity' ? bot : null
  }

  const startCopySync = (bot: Bot, sessionId: string): Promise<void> => {
    const home = botHomeFolder(bot)
    let incomplete = false
    const run = runWithSyncSlot(() =>
      linkBotOwnSkills(home, {
        agent: 'antigravity',
        platform: deps.platform,
        agentsFolderOnly: true,
        createMissingSkillsDir: false,
        onIncomplete: () => {
          incomplete = true
        }
      })
    ).catch((error: unknown) => {
      if (!isDefinitiveAbsence(error) && deps.botById(bot.id)) {
        incomplete = true
        console.warn("[bots] the bot's own skills could not be linked", bot.id, error)
      }
    })
    inFlightByBot.set(bot.id, run)
    void run.finally(() => {
      if (inFlightByBot.get(bot.id) === run) {
        inFlightByBot.delete(bot.id)
      }
      if (incomplete && deps.botById(bot.id)) {
        dirtySessions.set(sessionId, true)
      }
    })
    return run
  }

  return {
    noteSession,
    prepareSessionLaunch: async (record: AgentSessionRecord): Promise<void> => {
      dirtySessions.delete(record.sessionId)
      const bot = noteSession(record)
      if (!bot) {
        return
      }
      const agent = botSessionAgent(bot.agent, record.provider)
      await deps.scrubToolSecrets?.(bot, agent)
      await linkBotOwnSkills(botHomeFolder(bot), { agent, platform: deps.platform }).catch(
        (error: unknown) => {
          console.warn("[bots] the bot's own skills could not be linked", bot.id, error)
        }
      )
    },
    beforeHandover: (sessionId: string, signal?: AbortSignal, keepDirty = false) => {
      const bot = signal?.aborted ? null : copyModeBotOf(sessionId)
      if (!bot) {
        return null
      }
      const isDirty = keepDirty ? dirtySessions.has(sessionId) : dirtySessions.delete(sessionId)
      const pending = isDirty ? startCopySync(bot, sessionId) : inFlightByBot.get(bot.id)
      return pending ? waitWithTimeout(pending, waitMs, signal) : null
    },
    handedOver: (sessionId: string): void => {
      if (copyModeBotOf(sessionId)) {
        dirtySessions.set(sessionId, true)
      }
    },
    turnReplied: (sessionId: string): void => {
      const bot = copyModeBotOf(sessionId)
      if (!bot) {
        return
      }
      dirtySessions.delete(sessionId)
      void startCopySync(bot, sessionId)
    }
  }
}
