// Warn chats that are mid-turn when a usage limit is nearly spent, so they save their place before it cuts them off.

import { randomUUID } from 'node:crypto'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { AgentSessionPreDispatchError } from '../operations/structured-agent-session-operation-settlement'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'
import { usageLimitWarningMessage } from './usage-limit-warning-message'
import { createUsageLimitPauses } from './usage-limit-warning-pauses'
import { createUsageLimitWarningReadings } from './usage-limit-warning-readings'
import { personSentAfter } from '../../agent-session-journal/journal-sql-reads'
import type { JournalSqlReads } from '../../agent-session-journal/journal-sql-reads-types'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isBotGroupMemberSession } from '#shared/bots/bot-group'
import type { UsageLimitWarningAction } from '#shared/native-chat/settings/native-chat-usage-limit-warning'

// The least time between two checks of working chats, and before a turn has a place worth saving.
const CHECK_MS = 30_000
// How soon after a chat's news to look for the gap between two of its tool calls: a fast model
// leaves less than a second.
const TOOL_GAP_MS = 250
// Timers can stop while the computer sleeps, so a long wait for a reset is cut into short ones.
const MAX_WAIT_MS = 5 * 60_000
const WARNING_CALLER = { callerKey: 'trusted-local:usage-limit-warning' }

export type UsageLimitWarningDeps = {
  /** 0 is off. */
  percentLeft: () => number
  action: () => UsageLimitWarningAction
  /** OpenCode Go's limits, refreshed when stale; no chat's account names them. */
  readOpenCodeGoLimits: () => Promise<ProviderRateLimits | null>
  /** Whether an automation still waits for this chat's turn to end. */
  hasOpenAutomationRun?: (sessionId: string) => boolean
}

async function isToolRunning(reads: JournalSqlReads, turnItemId: string): Promise<boolean> {
  let found = false
  await reads.visitItems(
    { kinds: ['tool-call'], running: true },
    (_id, _sequence, _body, _attribution, { turnScope }) => {
      found ||= turnScope?.kind === 'turn' && turnScope.turnItemId === turnItemId
    }
  )
  return found
}

/** A coordinator or an automation takes an early end for the result, and a goal keeps its agent
 *  going. */
async function mayEndEarly(
  { store, hasOpenDispatch, usageLimitWarning }: StructuredAgentSessionMutationContext['deps'],
  sessionId: string,
  reads: JournalSqlReads
): Promise<boolean> {
  const record = store.getRecord(sessionId)
  return (
    record !== null &&
    hasOpenDispatch?.(record) !== true &&
    usageLimitWarning?.hasOpenAutomationRun?.(sessionId) !== true &&
    (await reads.threadGoalSource()).goal?.status !== 'active'
  )
}

/** Reads the host lazily: it starts while the host is still being built. */
export function startStructuredAgentSessionUsageLimitWarning(
  hostContext: () => StructuredAgentSessionMutationContext,
  host: StructuredAgentSessionHost
): { dispose: () => void } {
  let built: StructuredAgentSessionMutationContext | undefined
  const ctx = () => (built ??= hostContext())
  /** Chats at work; the first look at each turn tells whether it began this close to a limit. */
  const running = new Map<string, { since: number; turnId?: string; startedLow?: boolean }>()
  /** Warnings given, by chat, account and limit, each held until that limit resets. */
  const warned = new Map<string, number>()
  /** Chats asked to stop whose turn still runs, with the turn the request itself ended, if any. */
  const stopping = new Map<string, { askedAt: number; resetsAt: number; endedTurn?: string }>()
  /** Chats whose warning is due once their running tool ends. */
  const waitingForTool = new Set<string>()
  let checking = false
  let checkedAt = 0
  let next: { at: number; timer: ReturnType<typeof setTimeout> } | undefined
  let disposed = false
  const warn = (message: string, error: unknown, sessionId?: string) =>
    ctx().deps.logger.warn(message, { scope: 'usage-limit-warning', sessionId, error })

  /** Joins the running turn, or opens one when the chat is at rest. `admit` decides last, with no
   *  other send to this chat in between; false sends nothing. */
  const send = async (sessionId: string, text: string, admit: () => Promise<boolean>) => {
    const context = ctx()
    try {
      const result = await host.send(WARNING_CALLER, {
        ...structuredAgentSessionMessageSendMutation({
          sessionId,
          clientOperationId: createStructuredAgentSessionOperationId(randomUUID, context.now()),
          expectedRuntimeFence: structuredAgentSessionConversationFence(
            context.deps.store,
            sessionId
          ),
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
        }),
        // Keeps it from taking the chat to an agent picked for the person's next message.
        continuation: true,
        beforeRun: async () => {
          if (!(await admit())) {
            throw new RestartContinuationSupersededError()
          }
        }
      })
      if (!result.ok) {
        throw new AgentSessionPreDispatchError(result.refusal.message)
      }
    } catch (error) {
      if (!(error instanceof RestartContinuationSupersededError)) {
        throw error
      }
    }
  }

  const readings = createUsageLimitWarningReadings(ctx)
  const pauses = createUsageLimitPauses({ ctx, send, nearlySpent: readings.nearlySpent, warn })

  /** Returns whether a due warning waits for a running tool. */
  const warnChat = async (sessionId: string, percent: number): Promise<boolean> => {
    const { deps } = ctx()
    const record = deps.store.getRecord(sessionId)
    if (
      !record ||
      stopping.has(sessionId) ||
      deps.ephemeralSession?.(sessionId) === true ||
      // A bot's closing words go to the thread that woke it; a status meant for itself would too.
      isBotGroupMemberSession(sessionId) ||
      deps.isBotHome?.(record.location.workspaceId) === true
    ) {
      return false
    }
    const { reads } = (await ctx().conversation(sessionId)).journal
    const turn = await reads.runningTurn({ root: true })
    const nearly = turn && (await readings.nearlySpent(sessionId, percent))
    const chat = running.get(sessionId)
    if (!turn || !nearly || !chat) {
      return false
    }
    const low = nearly.filter(({ percentLeft }) => percentLeft > 0)
    // By id: a turn can follow the last one without the chat being seen at rest in between.
    if (chat.turnId !== turn.turnId) {
      chat.turnId = turn.turnId
      chat.startedLow = low.length > 0
    }
    const due = low.filter(({ key }) => !warned.has(key))
    const limit = due.at(0)
    if (!limit || Date.now() - chat.since < CHECK_MS) {
      return false
    }
    // OpenCode takes a message mid-turn only by ending its prompt, which would cut off a tool.
    const endsTurn =
      (deps.adapter.steeringMode?.(sessionId) ??
        deps.agents.capabilities(record.provider)?.steering) !== 'inject'
    let waitsForTool = endsTurn && (await isToolRunning(reads, turn.item.itemId))
    if (waitsForTool) {
      return true
    }
    // Otherwise it only saves its place. A turn started this close to the limit was meant to run.
    const stop =
      deps.usageLimitWarning?.action() === 'stop' &&
      !chat.startedLow &&
      (await mayEndEarly(deps, sessionId, reads))
    try {
      const text = usageLimitWarningMessage(due, stop ? 'stop' : 'keep-going')
      await send(sessionId, text, async () => {
        waitsForTool = endsTurn && (await isToolRunning(reads, turn.item.itemId))
        // The choice was made for this turn as it was; the next check makes a new one.
        if (
          waitsForTool ||
          running.get(sessionId) !== chat ||
          (await reads.runningTurn({ root: true }))?.turnId !== turn.turnId ||
          (stop && !(await mayEndEarly(deps, sessionId, reads)))
        ) {
          return false
        }
        due.forEach(({ key, resetsAt }) => warned.set(key, resetsAt))
        // Before the send returns: the turn can end first.
        if (stop) {
          stopping.set(sessionId, {
            askedAt: Date.now(),
            resetsAt: limit.resetsAt,
            endedTurn: endsTurn ? turn.turnId : undefined
          })
        }
        return true
      })
    } catch (error) {
      stopping.delete(sessionId)
      if (error instanceof AgentSessionPreDispatchError) {
        // Nothing was sent, so the next check tries again.
        due.forEach(({ key }) => warned.delete(key))
      }
      throw error
    }
    return waitsForTool
  }

  const pauseChat = async (
    sessionId: string,
    turnId: string,
    { askedAt, resetsAt }: { askedAt: number; resetsAt: number }
  ) => {
    const { journal } = await ctx().conversation(sessionId)
    // A person who wrote while the agent wrapped up has taken the chat over.
    if (!(await personSentAfter(journal.reads, askedAt))) {
      await pauses.add(sessionId, { turnId, resetsAt })
      checkIn(CHECK_MS)
    }
  }

  const check = async () => {
    const usageLimitWarning = disposed ? undefined : ctx().deps.usageLimitWarning
    if (!usageLimitWarning) {
      return
    }
    if (checking) {
      checkIn(CHECK_MS)
      return
    }
    checking = true
    checkedAt = Date.now()
    readings.startCheck()
    waitingForTool.clear()
    try {
      for (const [key, resetsAt] of warned) {
        if (resetsAt <= ctx().now()) {
          warned.delete(key)
        }
      }
      checkIn(await pauses.continueDue())
      const percent = usageLimitWarning.percentLeft()
      for (const sessionId of percent > 0 ? running.keys() : []) {
        try {
          if (await warnChat(sessionId, percent)) {
            waitingForTool.add(sessionId)
          }
        } catch (error) {
          warn('a usage-limit warning was not sent', error, sessionId)
        }
      }
    } finally {
      checking = false
    }
  }

  /** One check at a time is scheduled, the earliest asked for, and none while nothing is due. */
  const checkIn = (ms: number) => {
    const wait = Math.min(ms, MAX_WAIT_MS)
    const at = Date.now() + wait
    if (disposed || ms === Infinity || (next && next.at <= at)) {
      return
    }
    clearTimeout(next?.timer)
    const timer = setTimeout(() => {
      next = undefined
      check().catch((error: unknown) => warn('a usage-limit check failed', error))
    }, wait)
    timer.unref?.()
    next = { at, timer }
  }

  const unsubscribe = host.subscribeTurnCompletions({
    id: 'host-usage-limit-warning',
    emit: (event) => {
      if (event.type !== 'completion') {
        return
      }
      const { sessionId, turnId, outcome, awaitingUser } = event.completion
      const stop = stopping.get(sessionId)
      if (!stop || stop.endedTurn === turnId) {
        return
      }
      stopping.delete(sessionId)
      // A turn the limit itself cut off belongs to the usage-limit continue.
      if (outcome === 'success' && !awaitingUser) {
        pauseChat(sessionId, turnId, stop).catch((error: unknown) =>
          warn('saving a usage-limit pause failed', error, sessionId)
        )
      }
    },
    // An agent acts on a warning at its next step, which is news of its chat, so nothing polls.
    onObserved: (sessionId, isRunning, awaitingPerson) => {
      if (isRunning && !awaitingPerson) {
        if (!running.has(sessionId)) {
          running.set(sessionId, { since: Date.now() })
        }
        const sinceCheck = Date.now() - checkedAt
        checkIn(waitingForTool.has(sessionId) ? TOOL_GAP_MS : Math.max(0, CHECK_MS - sinceCheck))
        return
      }
      running.delete(sessionId)
      if (pauses.has(sessionId)) {
        checkIn(CHECK_MS)
      }
    },
    onClosed: (sessionId) => {
      running.delete(sessionId)
      stopping.delete(sessionId)
    }
  })
  // Finds the chats an earlier run left paused.
  checkIn(CHECK_MS)
  return {
    dispose: () => {
      disposed = true
      clearTimeout(next?.timer)
      unsubscribe()
    }
  }
}
