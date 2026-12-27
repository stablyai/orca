// Compact chats automatically: right after a settled turn crosses its provider's auto-compact policy,
// else before Claude's 1h prompt cache expires while idle above 200k tokens. One timer per chat, and
// any compaction (ours, the user's or the agent's own) resets usage to unknown, so no point is compacted twice.

import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { retainedStructuredAgentSessionWork } from '../delivery/structured-agent-session-outgrown-retirement'
import { structuredAgentSessionChildHasOpenWork } from '../termination/structured-agent-session-idle-sweep'
import { agentSessionConversationCommandFields } from '../../../../shared/agent-session/conversation-context/agent-session-conversation-command'
import {
  contextUsageUsedTokens,
  nativeChatAutoCompactReading,
  type NativeChatAutoCompactPolicy
} from '#shared/native-chat/settings/native-chat-auto-compact'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '#shared/agent-session/journal/agent-session-turn-notice'
import { getRuntimeDesktopSurface } from '../../../runtime/construction/runtime-desktop-surface'
import {
  createAutoCompactGuard,
  type AutoCompactPauseReason
} from './structured-agent-session-auto-compact-guard'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import { isStructuredAgentSessionCommandTurnId } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { randomUUID } from 'node:crypto'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { agentSessionAccountHomesEqual } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

const ONE_HOUR_MS = 60 * 60_000
// A timer that wakes late (after sleep) must still leave time to resume a stopped agent.
const LATEST_START_BEFORE_EXPIRY_MS = 2 * 60_000
// Brief settle window after turn completion so queued follow-ups or final usage flushes land first.
const THRESHOLD_COMPACTION_DELAY_MS = 1_500
const IDLE_COMPACTION_CALLER = { callerKey: 'trusted-local:idle-compaction' }
const PAUSED_NOTE_KEY = 'components.native-chat.notices.autoCompactPaused'
const PAUSED_NOTE_TEXT =
  "Auto-compact is paused for this chat: compacting didn't bring the context under its threshold. It resumes after you run /compact, clear the chat, or change the auto-compact setting."

/** The main thread's prompt cache as its last request left it; it lives from `requestedAt`. */
export type AgentSessionPromptCacheClock = {
  requestedAt: number
  ttlMs: number
  contextTokens: number
}

export { contextUsageUsedTokens }

function claudeAutoCompactOff(usage: AgentSessionContextUsage | undefined): boolean {
  return usage?.used?.kind === 'report' && usage.used.autoCompactAtTokens === undefined
}

export function idleCompactionDue(
  clock: AgentSessionPromptCacheClock | null
): { dueAt: number; expiresAt: number } | null {
  if (!clock || clock.ttlMs !== ONE_HOUR_MS || clock.contextTokens < 200_000) {
    return null
  }
  return {
    dueAt: clock.requestedAt + clock.ttlMs * 0.9,
    expiresAt: clock.requestedAt + clock.ttlMs
  }
}

type IdleState = {
  turnContextUsage: AgentSessionContextUsage | undefined
  sessionContextUsage: AgentSessionContextUsage
}

/** The chat as a compaction would find it, or null when it isn't settled and idle on this turn. */
async function readIdleState(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  turnId: string
): Promise<IdleState | null> {
  const { store, usageLimitAutoContinue } = context.deps
  const record = store.getRecord(sessionId)
  if (
    !record ||
    store.isSessionExplicitlyClosed(sessionId) ||
    usageLimitAutoContinue?.isWorkspaceAsleep(
      record.location.workspaceId,
      record.location.executionHostId
    ) === true
  ) {
    return null
  }
  // A resumed agent runs on the account selected now; another account can't read this cache.
  const launched = context.sessions.get(sessionId)?.child ? undefined : record.launchedAccount
  const launchHome = launched && (await context.deps.launchAccountHome?.(record, 'identity'))
  if (launched && launchHome && !agentSessionAccountHomesEqual(launchHome, launched.accountHome)) {
    return null
  }
  const { journal } = await context.conversation(sessionId)
  const [turn, pending, queued, sessionContextUsage] = await Promise.all([
    journal.reads.newestTurn(),
    journal.reads.pendingSubmissions(),
    journal.queuedMessages.list(),
    journal.reads.optionsContext(true).then((options) => options.contextUsage ?? {})
  ])
  if (
    turn?.turnId !== turnId ||
    turn.state !== 'completed' ||
    pending.length > 0 ||
    queued.length > 0
  ) {
    return null
  }
  const work = retainedStructuredAgentSessionWork(context, sessionId)
  if (structuredAgentSessionChildHasOpenWork(work, await work.currentWork())) {
    return null
  }
  return { turnContextUsage: turn.contextUsage, sessionContextUsage }
}

function autoCompactPolicy(
  context: StructuredAgentSessionMutationContext,
  sessionId: string
): NativeChatAutoCompactPolicy | null {
  const record = context.deps.store.getRecord(sessionId)
  if (!record || context.deps.agents.capabilities(record.provider)?.compact !== true) {
    return null
  }
  return context.deps.idleCompaction?.policy?.(record.provider) ?? null
}

/** Tells the chat its auto-compaction paused, as a notice its agent never sees. */
async function notePaused(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  reason: AutoCompactPauseReason
): Promise<void> {
  context.deps.logger.warn('auto-compaction paused for this chat', {
    scope: 'idle-compaction',
    sessionId,
    reason
  })
  const text =
    getRuntimeDesktopSurface().translateNotification?.(PAUSED_NOTE_KEY, PAUSED_NOTE_TEXT) ??
    PAUSED_NOTE_TEXT
  const { journal } = await context.conversation(sessionId)
  await journal.appendItem(
    { provider: 'orca', clientMessageId: `auto-compact-paused:${randomUUID()}` },
    {
      kind: 'status',
      text,
      tone: 'notice',
      presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
    },
    {
      fence: structuredAgentSessionConversationFence(context.deps.store, sessionId),
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
}

async function sendCompaction(
  context: StructuredAgentSessionMutationContext,
  host: StructuredAgentSessionHost,
  sessionId: string
): Promise<void> {
  const result = await host.conversationCommand(IDLE_COMPACTION_CALLER, {
    envelope: {
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID, context.now()),
      expectedRuntimeFence: structuredAgentSessionConversationFence(context.deps.store, sessionId),
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.conversationCommand',
        sessionId,
        fields: agentSessionConversationCommandFields('compact')
      })
    },
    command: 'compact',
    idle: true
  })
  // An unconfirmed handover may still run; only a refusal leaves no compaction to release after.
  const refusal = result.ok
    ? result.value.state === 'completed' && result.value.error
    : result.refusal.message
  if (refusal) {
    throw new Error(refusal)
  }
}

/** Reads the host lazily: it starts while the host is still being built. */
export function startStructuredAgentSessionIdleCompaction(
  hostContext: () => StructuredAgentSessionMutationContext,
  host: StructuredAgentSessionHost
): {
  commandRequested: (params: {
    envelope: { sessionId: string }
    command: string
    idle?: true
  }) => void
  dispose: () => void
} {
  let built: StructuredAgentSessionMutationContext | undefined
  const ctx = () => (built ??= hostContext())
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const guard = createAutoCompactGuard(() => ctx().now())
  // Agents started only to compact: let go once that compaction has run.
  const releaseAfter = new Map<string, 'sent' | 'running'>()
  let disposed = false
  const enabled = () => !disposed && ctx().deps.idleCompaction?.enabled() === true
  const tooLate = (expiresAt: number) => ctx().now() > expiresAt - LATEST_START_BEFORE_EXPIRY_MS
  const warn = (message: string, sessionId: string, error: unknown) =>
    ctx().deps.logger.warn(message, { scope: 'idle-compaction', sessionId, error })
  const cancel = (sessionId: string) => {
    clearTimeout(timers.get(sessionId))
    timers.delete(sessionId)
  }
  // A cache is per model and provider session; a cleared or switched chat has nothing to compact.
  const conversation = (sessionId: string) => {
    const record = ctx().deps.store.getRecord(sessionId)
    return record
      ? JSON.stringify([
          record.provider,
          record.options,
          agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.nativeId,
          record.providerContextBoundary?.operationId
        ])
      : null
  }

  const stillIdleForCache = async (sessionId: string, turnId: string): Promise<boolean> => {
    const idle = await readIdleState(ctx(), sessionId, turnId)
    return idle !== null && !claudeAutoCompactOff(idle.turnContextUsage)
  }

  const policyFor = (sessionId: string) => (disposed ? null : autoCompactPolicy(ctx(), sessionId))
  // A new conversation or policy starts the loop guard over.
  const guardKey = (sessionId: string, policy: NativeChatAutoCompactPolicy | null) =>
    JSON.stringify([conversation(sessionId), policy])

  const armIdleCacheCompaction = (sessionId: string, turnId: string) => {
    if (guard.isPaused(sessionId, guardKey(sessionId, policyFor(sessionId)))) {
      return
    }
    const due = enabled()
      ? idleCompactionDue(ctx().deps.adapter.promptCacheClock?.(sessionId) ?? null)
      : null
    if (!due || tooLate(due.expiresAt)) {
      return
    }
    const armed = conversation(sessionId)
    const wanted = () => enabled() && !tooLate(due.expiresAt) && conversation(sessionId) === armed
    const fire = async () => {
      timers.delete(sessionId)
      try {
        // Ask again after the reads: the chat, the setting or the host may have moved meanwhile.
        if (!wanted() || !(await stillIdleForCache(sessionId, turnId)) || !wanted()) {
          return
        }
        // Before sending: the compaction may start running before the send returns.
        if (!ctx().sessions.get(sessionId)?.child) {
          releaseAfter.set(sessionId, 'sent')
        }
        guard.sent(sessionId, guardKey(sessionId, policyFor(sessionId)))
        await sendCompaction(ctx(), host, sessionId)
      } catch (error) {
        releaseAfter.delete(sessionId)
        warn('idle compaction was not sent', sessionId, error)
      }
    }
    const timer = setTimeout(() => void fire(), Math.max(0, due.dueAt - ctx().now()))
    timer.unref?.()
    timers.set(sessionId, timer)
  }

  const arm = (sessionId: string, turnId: string) => {
    if (policyFor(sessionId) === null) {
      armIdleCacheCompaction(sessionId, turnId)
      return
    }
    const armed = conversation(sessionId)
    const wantedPolicy = () => (conversation(sessionId) === armed ? policyFor(sessionId) : null)
    const delayMs = Math.max(
      0,
      ctx().deps.idleCompaction?.thresholdDelayMs ?? THRESHOLD_COMPACTION_DELAY_MS
    )
    const fire = async () => {
      timers.delete(sessionId)
      try {
        if (wantedPolicy() === null) {
          armIdleCacheCompaction(sessionId, turnId)
          return
        }
        const idle = await readIdleState(ctx(), sessionId, turnId)
        if (!idle) {
          if (!timers.has(sessionId) && conversation(sessionId) === armed) {
            armIdleCacheCompaction(sessionId, turnId)
          }
          return
        }
        await fireThreshold(sessionId, turnId, idle, wantedPolicy())
      } catch (error) {
        releaseAfter.delete(sessionId)
        warn('threshold auto-compaction was not sent', sessionId, error)
      }
    }
    const timer = setTimeout(() => void fire(), delayMs)
    timer.unref?.()
    timers.set(sessionId, timer)
  }

  const fireThreshold = async (
    sessionId: string,
    turnId: string,
    idle: IdleState,
    policy: NativeChatAutoCompactPolicy | null
  ) => {
    const usage =
      idle.sessionContextUsage.used !== undefined ? idle.sessionContextUsage : idle.turnContextUsage
    // Out of the box, a Claude whose own auto-compact was turned off is left as configured there.
    if (policy === null || (policy.source === 'default' && claudeAutoCompactOff(usage))) {
      armIdleCacheCompaction(sessionId, turnId)
      return
    }
    const key = guardKey(sessionId, policy)
    const reading = nativeChatAutoCompactReading(policy, usage)
    const decision = guard.decide(sessionId, key, reading)
    if (decision.kind === 'pause') {
      await notePaused(ctx(), sessionId, decision.reason)
      return
    }
    if (decision.kind === 'skip' || !reading) {
      armIdleCacheCompaction(sessionId, turnId)
      return
    }
    if (!ctx().sessions.get(sessionId)?.child) {
      releaseAfter.set(sessionId, 'sent')
    }
    guard.sent(sessionId, key, reading)
    await sendCompaction(ctx(), host, sessionId)
  }

  const unsubscribe = host.subscribeTurnCompletions({
    id: 'host-idle-compaction',
    emit: (event) => {
      if (event.type !== 'completion') {
        return
      }
      const { sessionId, turnId, outcome, awaitingUser } = event.completion
      cancel(sessionId)
      // Never trigger auto-compaction from a compaction command turn's own completion.
      if (
        outcome === 'success' &&
        !awaitingUser &&
        !isStructuredAgentSessionCommandTurnId(turnId)
      ) {
        arm(sessionId, turnId)
      }
    },
    onObserved: (sessionId, running) => {
      if (running) {
        cancel(sessionId)
      }
      const state = releaseAfter.get(sessionId)
      if (state === 'sent' && running) {
        releaseAfter.set(sessionId, 'running')
      } else if (state === 'running' && !running) {
        releaseAfter.delete(sessionId)
        void host
          .releaseIdleSession(sessionId)
          .catch((error: unknown) =>
            warn('idle compaction could not release the agent', sessionId, error)
          )
      }
    },
    // Idle stop closes chats too, so a close keeps the timer; there is nothing left to release.
    onClosed: (sessionId) => releaseAfter.delete(sessionId)
  })
  return {
    /** Every conversation command passes here; a /compact Orca didn't send is the person's. */
    commandRequested: (params: {
      envelope: { sessionId: string }
      command: string
      idle?: true
    }) => {
      if (params.command === 'compact' && !params.idle) {
        guard.manualCompaction(params.envelope.sessionId)
      }
    },
    dispose: () => {
      disposed = true
      unsubscribe()
      timers.forEach((timer) => clearTimeout(timer))
      timers.clear()
      releaseAfter.clear()
    }
  }
}
