import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { AgentSessionUsageLimitPause } from '#shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import { NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { isUsageLimitChatOpen } from './structured-agent-session-usage-limit-disposition'
import {
  USAGE_LIMIT_RESET_CONTINUE_MESSAGE,
  type NearlySpentUsageLimit
} from './usage-limit-warning-message'

// A reading can trail the reset it describes.
const RESET_GRACE_MS = 60_000
const RETRY_MS = 30_000
const SLOWEST_RETRY_MS = 8 * 60_000
// Usage can take a moment to load when first asked for; some logins never report any.
const FIRST_READING_MS = 2 * 60_000
// One reset can free many chats; starting them all at once would load the computer.
const CONTINUES_PER_CHECK = 2

/** How often continuing a chat failed and when to try again, and since when no usage was found for
 *  it. */
type PausedChat = { failures: number; retryAt?: number; unreadSince?: number }

/** Chats that ended their turn early because Orca asked, each continued once its limit resets. */
export function createUsageLimitPauses({
  ctx,
  send,
  nearlySpent,
  warn
}: {
  ctx: () => StructuredAgentSessionMutationContext
  /** Opens a turn unless `admit`, asked last, answers false. */
  send: (sessionId: string, text: string, admit: () => Promise<boolean>) => Promise<void>
  nearlySpent: (sessionId: string, percent: number) => Promise<NearlySpentUsageLimit[] | null>
  warn: (message: string, error: unknown, sessionId: string) => void
}): {
  has: (sessionId: string) => boolean
  add: (sessionId: string, pause: AgentSessionUsageLimitPause) => Promise<void>
  /** Returns how long until a paused chat is worth another look; Infinity when none is. */
  continueDue: () => Promise<number>
} {
  /** Unset until the saved ones are listed. */
  let paused: Map<string, PausedChat> | undefined
  let nextLookAt = 0

  /** `ofTurn` changes only that turn's pause, as a later turn can save its own meanwhile. */
  const save = (sessionId: string, pause: AgentSessionUsageLimitPause | null, ofTurn?: string) =>
    ctx().deps.store.updateRecord(sessionId, { kind: 'usage-limit-pause', pause, ofTurn })

  const forget = (sessionId: string, chat: PausedChat) => {
    if (paused?.get(sessionId) === chat) {
      paused.delete(sessionId)
    }
  }

  /** Whether the open chat still rests where it paused: nothing sent, queued, run or cleared
   *  since, and no newer automation run in its place. */
  const isResting = async (sessionId: string, { turnId }: AgentSessionUsageLimitPause) => {
    const { store, usageLimitAutoContinue } = ctx().deps
    const { journal } = await ctx().conversation(sessionId)
    const [turn, pending, queued] = await Promise.all([
      journal.reads.newestTurn(),
      journal.reads.pendingSubmissions(),
      journal.queuedMessages.list()
    ])
    return (
      turn?.turnId === turnId &&
      pending.length === 0 &&
      queued.length === 0 &&
      isUsageLimitChatOpen(store, sessionId) &&
      usageLimitAutoContinue?.isSupersededRun?.(sessionId, turn.completedAt) !== true
    )
  }

  /** Returns whether it started the chat again, or how long until it is worth another look. */
  const continuePaused = async (sessionId: string, chat: PausedChat): Promise<boolean | number> => {
    const { store, usageLimitAutoContinue, usageLimitWarning } = ctx().deps
    const record = store.getRecord(sessionId)
    const pause = record?.usageLimitPause
    let continued = false
    if (record && pause && ctx().now() < pause.resetsAt + NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS) {
      const { workspaceId, executionHostId } = record.location
      const overdue = ctx().now() - (pause.resetsAt + RESET_GRACE_MS)
      if (overdue < 0) {
        return -overdue
      }
      if (
        !isUsageLimitChatOpen(store, sessionId) ||
        usageLimitAutoContinue?.isWorkspaceAsleep(workspaceId, executionHostId) === true
      ) {
        // Opening the chat brings news of it sooner; without any, look less and less often.
        return Math.max(RETRY_MS, overdue)
      }
      // 0 finds only the limits already spent.
      const percent = usageLimitWarning?.action() === 'stop' ? usageLimitWarning.percentLeft() : 0
      const others = await nearlySpent(sessionId, percent)
      chat.unreadSince = others ? undefined : (chat.unreadSince ?? Date.now())
      if (chat.unreadSince && Date.now() - chat.unreadSince < FIRST_READING_MS) {
        return RETRY_MS
      }
      if (others?.length) {
        const resetsAt = Math.max(...others.map((limit) => limit.resetsAt))
        await save(sessionId, { ...pause, resetsAt }, pause.turnId)
        return resetsAt + RESET_GRACE_MS - ctx().now()
      }
      if (await isResting(sessionId, pause)) {
        await send(sessionId, USAGE_LIMIT_RESET_CONTINUE_MESSAGE, async () => {
          continued = await isResting(sessionId, pause)
          return continued
        })
      }
      if (!continued && !isUsageLimitChatOpen(store, sessionId)) {
        return RETRY_MS
      }
    }
    if (pause) {
      await save(sessionId, null, pause.turnId)
    }
    // Only once cleared, so a clearing that failed is tried again.
    forget(sessionId, chat)
    return continued
  }

  return {
    has: (sessionId) => paused?.has(sessionId) === true,
    add: async (sessionId, pause) => {
      // Listed only once saved: a look in between would find no pause and clear it.
      await save(sessionId, pause)
      paused?.set(sessionId, { failures: 0 })
    },
    continueDue: async () => {
      // Asked far more often while another chat waits for a gap between two tool calls.
      const rest = nextLookAt - Date.now()
      if (rest > 0) {
        return paused?.size ? rest : Infinity
      }
      nextLookAt = Date.now() + RETRY_MS
      paused ??= new Map(
        ctx()
          .deps.store.listRecords()
          .flatMap((record): [string, PausedChat][] =>
            record.usageLimitPause ? [[record.sessionId, { failures: 0 }]] : []
          )
      )
      let started = 0
      let wait = Infinity
      for (const [sessionId, chat] of paused) {
        if (started >= CONTINUES_PER_CHECK) {
          return RETRY_MS
        }
        const held = (chat.retryAt ?? 0) - Date.now()
        if (held > 0) {
          wait = Math.min(wait, held)
          continue
        }
        try {
          const result = await continuePaused(sessionId, chat)
          if (typeof result === 'number') {
            wait = Math.min(wait, result)
          } else if (result) {
            started += 1
          }
        } catch (error) {
          warn('continuing a chat after its usage limit reset failed', error, sessionId)
          // Slower each time, but not given up: the agent only stopped because Orca asked.
          const retryIn = Math.min(RETRY_MS * 2 ** chat.failures, SLOWEST_RETRY_MS)
          chat.failures += 1
          chat.retryAt = Date.now() + retryIn
          wait = Math.min(wait, retryIn)
        }
      }
      nextLookAt = Math.min(nextLookAt, Date.now() + wait)
      return wait
    }
  }
}
