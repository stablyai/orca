// At a bot chat's turn end: whether to ask it to save memory before its context fills. One save per
// context window (bot-memory-save-window.ts), only while the chat is idle, and never for workers,
// automation runs, look-arounds, tidy-ups or group rooms. The save is Orca's own turn
// (`origin: 'memory-save'`), which the chat draws as a divider and which no one can steer into.
import type { AgentSessionContextUsage } from '../../shared/agent-session/conversation-context/agent-session-context-usage'
import { selectStructuredAgentContextUsage } from '../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import type { AgentJournalMemorySave } from '../../shared/agent-session/journal/agent-journal-bot-message-fields'
import {
  BOT_MEMORY_SAVE_ATTEMPTED,
  botMemorySaveReading,
  botMemorySaveStep,
  type BotMemorySaveWindowState
} from '../../shared/bots/bot-memory-save-window'
import type { BotMemorySaveLedger } from './bot-memory-save-ledger'

// Workflow only: what to save and where, never how the bot should sound.
export const BOT_MEMORY_SAVE_PROMPT =
  '[Orca: this chat\'s context is getting full. Save what should outlast this context. Owner rules, decisions, preferences and lessons go in MEMORY.md as dated lines, with details in memory/<topic>.md; change or remove a line with `orca bot memory forget`. Put the status of open work in your items (`orca bot item …`), not MEMORY.md. Don\'t start new work, message anyone or post anywhere. Reply with one short line saying what you saved, or "No memory changes."]'

/** The bot a chat saves memory for: only its Home chat (automations that reuse it included) or a
 *  chat answering one of its connector conversations, never a run's own conversation in its folder
 *  (automation, Look around, Tidy-up), a worker or a group room; null for a paused bot. */
export function botMemorySaveChatBot(input: {
  bot: { id: string; paused?: boolean; chatSessionId?: string | null } | null
  sessionId: string
  answersConnector: (botId: string) => boolean
  /** A bot-own chat (not a worker) that is no group room, look-around or tidy-up. */
  ownChat: () => boolean
}): string | null {
  const { bot, sessionId } = input
  if (!bot || bot.paused) {
    return null
  }
  return (bot.chatSessionId === sessionId || input.answersConnector(bot.id)) && input.ownChat()
    ? bot.id
    : null
}

export type BotMemorySaveWatchDeps = {
  ledger: BotMemorySaveLedger
  /** The bot whose own Home or connector chat this is, unpaused; null for anything else. */
  ownChatBot: (sessionId: string) => string | null
  /** The chat's newest context facts, as the composer ring reads them. */
  contextUsage: (sessionId: string) => Promise<AgentSessionContextUsage>
  /** Nothing running, no prompt open, nothing queued and nothing blocking a send. */
  idle: (sessionId: string) => Promise<boolean>
  /** `refused`: the chat's writer did not admit it (it never parks a save behind other work). */
  /** `afterTurnId`: the turn whose end triggered it. The chat's writer refuses the save once a newer
   *  turn exists, and the bot's eligibility is read again under its lock. */
  send: (
    botId: string,
    sessionId: string,
    memorySave: AgentJournalMemorySave,
    afterTurnId: string
  ) => Promise<'admitted' | 'refused'>
  warn?: (message: string, error: unknown) => void
  /** Runs `check` later and returns its cancel; a due save that found the chat busy looks again a
   *  bounded number of times, since a turn end can be seen before its chat reads idle. */
  later?: (check: () => void, delayMs: number) => () => void
}

/** Second looks for a due save that found the chat busy; a later turn end starts over. */
export const BOT_MEMORY_SAVE_BUSY_RECHECK_MS = [1_000, 5_000] as const

function unrefLater(check: () => void, delayMs: number): () => void {
  const timer = setTimeout(check, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export type BotMemorySaveWatch = {
  /** Resolves once this turn end's decision (and any send) is made; never rejects. `succeeded`: the
   *  turn ended as intended. A stopped, failed or cut turn may still be continued, so it starts no
   *  save (a save's turn would take the cut's place); its reading still re-arms the window. */
  turnEnded: (sessionId: string, succeeded: boolean, turnId: string) => Promise<void>
}

/** The ring's own number and hedge, so the divider and the composer agree at the moment of saving. */
function ringReading(usage: AgentSessionContextUsage): AgentJournalMemorySave {
  const ring = selectStructuredAgentContextUsage([], usage)
  return ring ? { percent: ring.percentage, estimated: ring.estimated } : {}
}

export function createBotMemorySaveWatch(deps: BotMemorySaveWatchDeps): BotMemorySaveWatch {
  // One decision per chat at a time: two quick turn ends can't both start a save.
  const deciding = new Map<string, Promise<void>>()
  const later = deps.later ?? unrefLater
  // Each turn end cancels the chat's pending second look, so at most one timer waits per chat
  // and a look never acts on a turn end a newer one has superseded. Both are dropped once the
  // chat's decision is done, so chats that never save hold nothing.
  const ends = new Map<string, { end: number; succeeded: boolean; turnId: string }>()
  // A look's slot holds its own record: only that record's timer, or a newer turn end, removes it.
  const looks = new Map<string, { cancel: () => void }>()
  const current = (sessionId: string, end: number) => ends.get(sessionId)?.end === end
  // The turn end whose decision wrote the chat's unsent save reservation, while that decision runs.
  const reservations = new Map<string, number>()
  const arm = (sessionId: string, end: number, recheck: number, delay: number) => {
    looks.get(sessionId)?.cancel()
    const look = {
      cancel: later(() => {
        if (looks.get(sessionId) === look) {
          looks.delete(sessionId)
        }
        void enqueue(sessionId, () => decide(sessionId, end, recheck + 1))
      }, delay)
    }
    looks.set(sessionId, look)
  }
  const decide = async (sessionId: string, end: number, recheck: number): Promise<void> => {
    if (!current(sessionId, end)) {
      return
    }
    const botId = deps.ownChatBot(sessionId)
    if (!botId) {
      return
    }
    // After every wait a newer turn end may own the chat: it decides from its own reading.
    const usage = await deps.contextUsage(sessionId)
    const reading = botMemorySaveReading(usage)
    if (!reading || !current(sessionId, end)) {
      return
    }
    const state = await deps.ledger.read(sessionId)
    if (!state || !current(sessionId, end)) {
      return
    }
    const step = botMemorySaveStep(state, reading)
    if (step.state !== state) {
      await deps.ledger.write(sessionId, step.state)
    }
    if (!step.due || !current(sessionId, end) || !ends.get(sessionId)?.succeeded) {
      return
    }
    const idle = await deps.idle(sessionId)
    if (!current(sessionId, end)) {
      return
    }
    if (!idle) {
      const delay = BOT_MEMORY_SAVE_BUSY_RECHECK_MS[recheck]
      if (delay !== undefined) {
        arm(sessionId, end, recheck, delay)
      }
      return
    }
    // The attempt reserves this window on disk before the send, so no failure, Stop or restart can
    // start a second save until usage drops and fills up again.
    await deps.ledger.write(sessionId, BOT_MEMORY_SAVE_ATTEMPTED)
    reservations.set(sessionId, end)
    try {
      // The write is a wait too: a newer turn end (a failed one, a Stop or a usage-limit cut) may
      // own the chat now. Nothing was sent, so the reservation is unused: undo it, never send.
      if (!current(sessionId, end) || !ends.get(sessionId)?.succeeded) {
        await undoReservation(sessionId, end, step.state)
        return
      }
      // A refusal proves nothing was sent (someone's message got in first): undo the reservation,
      // so the window stays open for the next idle turn end. An admitted send keeps it, and so does
      // a throw: the send may have landed.
      // Owned just above, so this is the end that triggered it; the writer checks it is still newest.
      const turnId = ends.get(sessionId)?.turnId ?? ''
      if ((await deps.send(botId, sessionId, ringReading(usage), turnId)) === 'refused') {
        await undoReservation(sessionId, end, step.state)
      }
    } finally {
      if (reservations.get(sessionId) === end) {
        reservations.delete(sessionId)
      }
    }
  }
  /** Restores the window only while this decision still owns the reservation it wrote. */
  const undoReservation = async (
    sessionId: string,
    end: number,
    state: BotMemorySaveWindowState
  ) => {
    if (reservations.get(sessionId) !== end) {
      return
    }
    reservations.delete(sessionId)
    await deps.ledger.write(sessionId, state)
  }
  const enqueue = (sessionId: string, run: () => Promise<void>): Promise<void> => {
    const previous = deciding.get(sessionId) ?? Promise.resolve()
    const next = previous
      .then(run)
      .catch((error: unknown) => deps.warn?.('[bots] memory save check failed', error))
      .finally(() => {
        if (deciding.get(sessionId) === next) {
          deciding.delete(sessionId)
          if (!looks.has(sessionId)) {
            ends.delete(sessionId)
          }
        }
      })
    deciding.set(sessionId, next)
    return next
  }
  let endCount = 0
  return {
    turnEnded: (sessionId, ended, turnId) => {
      const end = ++endCount
      looks.get(sessionId)?.cancel()
      looks.delete(sessionId)
      ends.set(sessionId, { end, succeeded: ended, turnId })
      return enqueue(sessionId, () => decide(sessionId, end, 0))
    }
  }
}
