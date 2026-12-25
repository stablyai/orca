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
// Usage can take a moment to load after Orca starts; some logins never report any.
const FIRST_READING_MS = 2 * 60_000
// One reset can free many chats; starting them all at once would load the computer.
const CONTINUES_AT_ONCE = 2
const MAX_FAILURES = 5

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
  /** By how often continuing the chat failed. Unset until the saved ones are listed. */
  let paused: Map<string, number> | undefined
  const startedAt = Date.now()

  const save = (sessionId: string, pause: AgentSessionUsageLimitPause | null) =>
    ctx().deps.store.updateRecord(sessionId, { kind: 'usage-limit-pause', pause })

  /** The turn that paused the chat, while it still rests there: nothing sent, queued, run or
   *  cleared since. */
  const restingTurn = async (sessionId: string, { turnId }: AgentSessionUsageLimitPause) => {
    const { journal } = await ctx().conversation(sessionId)
    const [turn, pending, queued] = await Promise.all([
      journal.reads.newestTurn(),
      journal.reads.pendingSubmissions(),
      journal.queuedMessages.list()
    ])
    return turn?.turnId === turnId && pending.length === 0 && queued.length === 0 ? turn : null
  }

  /** Returns whether it started the chat again, or how long until it is worth another look. */
  const continuePaused = async (sessionId: string): Promise<boolean | number> => {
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
      if (!others && Date.now() - startedAt < FIRST_READING_MS) {
        return RETRY_MS
      }
      if (others?.length) {
        const resetsAt = Math.max(...others.map((limit) => limit.resetsAt))
        await save(sessionId, { ...pause, resetsAt })
        return resetsAt + RESET_GRACE_MS - ctx().now()
      }
      const turn = await restingTurn(sessionId, pause)
      if (turn && usageLimitAutoContinue?.isSupersededRun?.(sessionId, turn.completedAt) !== true) {
        await send(sessionId, USAGE_LIMIT_RESET_CONTINUE_MESSAGE, async () => {
          continued =
            isUsageLimitChatOpen(store, sessionId) && (await restingTurn(sessionId, pause)) !== null
          return continued
        })
        if (!continued && !isUsageLimitChatOpen(store, sessionId)) {
          return RETRY_MS
        }
      }
    }
    paused?.delete(sessionId)
    await save(sessionId, null)
    return continued
  }

  return {
    has: (sessionId) => paused?.has(sessionId) === true,
    add: async (sessionId, pause) => {
      // Listed only once saved: a look in between would find no pause and clear it.
      await save(sessionId, pause)
      paused?.set(sessionId, 0)
    },
    continueDue: async () => {
      paused ??= new Map(
        ctx()
          .deps.store.listRecords()
          .flatMap((record): [string, number][] =>
            record.usageLimitPause ? [[record.sessionId, 0]] : []
          )
      )
      let started = 0
      let wait = Infinity
      for (const [sessionId, failures] of paused) {
        if (started >= CONTINUES_AT_ONCE) {
          return RETRY_MS
        }
        try {
          const result = await continuePaused(sessionId)
          if (typeof result === 'number') {
            wait = Math.min(wait, result)
          } else if (result) {
            started += 1
          }
        } catch (error) {
          warn('continuing a chat after its usage limit reset failed', error, sessionId)
          if (failures + 1 < MAX_FAILURES) {
            paused.set(sessionId, failures + 1)
            wait = Math.min(wait, RETRY_MS * 2 ** failures)
          } else {
            paused.delete(sessionId)
          }
        }
      }
      return wait
    }
  }
}
