// Catch-up cutoff for a bot's Home Chat: the previous accepted owner message time in the Home
// lineage, excluding mail and the current request, read from journal personal-input provenance.
import type { Bot } from '../../shared/bot-types'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Cap how many `/clear` lineage sessions one catch-up read will open, preventing unbounded cold opens. */
export const MAX_CATCHUP_LINEAGE_DEPTH = 10

export type BotCatchUpCutoff = {
  /** Epoch ms of the previous accepted owner message in the Home lineage; null when none exists. */
  cutoffAt: number | null
  /** Set when the Home journal could not be read so callers fall back to "Current snapshot". */
  unavailable?: true
}

export type BotCatchUpCutoffDeps = {
  store: Pick<AgentSessionRecordReader, 'getRecord' | 'listRecords' | 'lineageRevision'> | null
  recentPersonalInputTimes: (sessionId: string, limit: number) => Promise<readonly number[]>
  /** Calling session id, when invoked from a chat; excludes the current request only when in Home lineage. */
  callerSessionId?: string
}

/** Resolve the ordered Home `/clear` lineage (oldest to newest) for `chatSessionId`. */
export function botHomeLineage(
  chatSessionId: string,
  store: Pick<AgentSessionRecordReader, 'getRecord' | 'listRecords' | 'lineageRevision'> | null
): readonly string[] {
  if (!store) {
    return [chatSessionId]
  }
  const root = isOrcaSessionId(chatSessionId)
    ? canonicalOrcaSessionId(chatSessionId, store)
    : chatSessionId
  const running = resolveLineageRunningSession(store, root)
  return running.lineage.includes(chatSessionId)
    ? running.lineage
    : [...running.lineage, chatSessionId]
}

/** Read the previous accepted owner message timestamp in the bot's Home lineage. When called from
 *  inside the Home lineage, excludes the newest accepted personal input (the current catch-up
 *  request); otherwise returns the newest accepted owner message time. */
export async function readBotCatchUpCutoff(
  bot: Pick<Bot, 'chatSessionId'>,
  deps: BotCatchUpCutoffDeps
): Promise<BotCatchUpCutoff> {
  if (!bot.chatSessionId) {
    return { cutoffAt: null }
  }
  const lineage = botHomeLineage(bot.chatSessionId, deps.store)
  const excludeCurrent =
    deps.callerSessionId !== undefined && lineage.includes(deps.callerSessionId)
  const needed = excludeCurrent ? 2 : 1
  const collected: number[] = []
  const stopIndex = Math.max(0, lineage.length - MAX_CATCHUP_LINEAGE_DEPTH)
  for (
    let index = lineage.length - 1;
    index >= stopIndex && collected.length < needed;
    index -= 1
  ) {
    const sessionId = lineage[index]!
    try {
      const times = await deps.recentPersonalInputTimes(sessionId, needed - collected.length)
      for (const at of times) {
        if (Number.isFinite(at) && at > 0) {
          collected.push(at)
          if (collected.length >= needed) {
            break
          }
        }
      }
    } catch {
      return { cutoffAt: null, unavailable: true }
    }
  }
  return { cutoffAt: excludeCurrent ? (collected[1] ?? null) : (collected[0] ?? null) }
}

/** Runtime wrapper: ensures the structured agent-session host is installed before reading. */
export async function readRuntimeBotCatchUpCutoff(
  runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'>,
  bot: Pick<Bot, 'chatSessionId'>,
  callerSessionId?: string
): Promise<BotCatchUpCutoff> {
  if (!bot.chatSessionId) {
    return { cutoffAt: null }
  }
  try {
    await runtime.ensureStructuredAgentSessionHost()
  } catch {
    return { cutoffAt: null, unavailable: true }
  }
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return { cutoffAt: null, unavailable: true }
  }
  return readBotCatchUpCutoff(bot, {
    store: readAgentSessionRecordStore(),
    ...(callerSessionId !== undefined ? { callerSessionId } : {}),
    recentPersonalInputTimes: async (sessionId, limit) => {
      const reads = await host.journalReads(sessionId)
      return reads.recentPersonalInputTimes(limit)
    }
  })
}
