// Compact a long idle chat before its prompt cache expires, as Claude Code does in a terminal:
// Claude one-hour caches from 200k tokens at 90% of cache life, and Antigravity bot Home/Side
// chats (never workers) from 180k tokens after 10 minutes idle.

import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { retainedStructuredAgentSessionWork } from '../delivery/structured-agent-session-outgrown-retirement'
import { structuredAgentSessionChildHasOpenWork } from '../termination/structured-agent-session-idle-sweep'
import { agentSessionConversationCommandFields } from '../../../../shared/agent-session/conversation-context/agent-session-conversation-command'
import {
  contextTokensFromUsage,
  type AgentSessionContextUsed
} from '../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { randomUUID } from 'node:crypto'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { agentSessionAccountHomesEqual } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

const ONE_HOUR_MS = 60 * 60_000
export const ANTIGRAVITY_BOT_IDLE_COMPACTION_MIN_TOKENS = 180_000
export const ANTIGRAVITY_BOT_IDLE_COMPACTION_IDLE_MS = 10 * 60_000
// A timer that wakes late (after sleep) must still leave time to resume a stopped agent.
const LATEST_START_BEFORE_EXPIRY_MS = 2 * 60_000
const IDLE_COMPACTION_CALLER = { callerKey: 'trusted-local:idle-compaction' }

/** The main thread's prompt cache as its last request left it; it lives from `requestedAt`. */
export type AgentSessionPromptCacheClock = {
  requestedAt: number
  ttlMs: number
  contextTokens: number
}

export type IdleCompactionTarget = {
  provider?: AgentSessionRecord['provider']
  isBotChat?: boolean
}

export function turnContextTokens(used: AgentSessionContextUsed | undefined): number | null {
  if (used?.kind === 'estimate') {
    return contextTokensFromUsage(used.usage)
  }
  if (used?.kind === 'report') {
    return used.usedTokens
  }
  return null
}

export function idleCompactionDue(
  clock: AgentSessionPromptCacheClock | null,
  target?: IdleCompactionTarget
): { dueAt: number; expiresAt: number | null } | null {
  if (!clock) {
    return null
  }
  if (target?.provider === 'antigravity') {
    if (!target.isBotChat || clock.contextTokens < ANTIGRAVITY_BOT_IDLE_COMPACTION_MIN_TOKENS) {
      return null
    }
    return {
      dueAt: clock.requestedAt + ANTIGRAVITY_BOT_IDLE_COMPACTION_IDLE_MS,
      expiresAt: null
    }
  }
  if (clock.ttlMs !== ONE_HOUR_MS || clock.contextTokens < 200_000) {
    return null
  }
  return {
    dueAt: clock.requestedAt + clock.ttlMs * 0.9,
    expiresAt: clock.requestedAt + clock.ttlMs
  }
}

/** Reads the host lazily: it starts while the host is still being built. */
export function startStructuredAgentSessionIdleCompaction(
  hostContext: () => StructuredAgentSessionMutationContext,
  host: StructuredAgentSessionHost
): { dispose: () => void } {
  let built: StructuredAgentSessionMutationContext | undefined
  const ctx = () => (built ??= hostContext())
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const armTokens = new Map<string, number>()
  // Agents started only to compact: let go once that compaction has run.
  const releaseAfter = new Map<string, 'sent' | 'running'>()
  let disposed = false
  const enabled = () => !disposed && ctx().deps.idleCompaction?.enabled() === true
  const isBotChat = (record: AgentSessionRecord | null | undefined): boolean =>
    record != null && ctx().deps.idleCompaction?.isBotChat?.(record) === true
  const tooLate = (expiresAt: number | null) =>
    expiresAt !== null && ctx().now() > expiresAt - LATEST_START_BEFORE_EXPIRY_MS
  const warn = (message: string, sessionId: string, error: unknown) =>
    ctx().deps.logger.warn(message, { scope: 'idle-compaction', sessionId, error })
  const cancel = (sessionId: string) => {
    armTokens.set(sessionId, (armTokens.get(sessionId) ?? 0) + 1)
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

  const stillIdle = async (sessionId: string, turnId: string): Promise<boolean> => {
    const context = ctx()
    const { store, usageLimitAutoContinue } = context.deps
    const record = store.getRecord(sessionId)
    if (
      !record ||
      store.isSessionExplicitlyClosed(sessionId) ||
      (record.provider === 'antigravity' && !isBotChat(record)) ||
      usageLimitAutoContinue?.isWorkspaceAsleep(
        record.location.workspaceId,
        record.location.executionHostId
      ) === true
    ) {
      return false
    }
    // A resumed agent runs on the account selected now; another account can't read this cache.
    const launched = context.sessions.get(sessionId)?.child ? undefined : record.launchedAccount
    const launchHome = launched && (await context.deps.launchAccountHome?.(record, 'identity'))
    if (
      launched &&
      launchHome &&
      !agentSessionAccountHomesEqual(launchHome, launched.accountHome)
    ) {
      return false
    }
    const { journal } = await context.conversation(sessionId)
    const [turn, pending, queued] = await Promise.all([
      journal.reads.newestTurn(),
      journal.reads.pendingSubmissions(),
      journal.queuedMessages.list()
    ])
    const used = turn?.contextUsage?.used
    if (
      turn?.turnId !== turnId ||
      turn.state !== 'completed' ||
      pending.length > 0 ||
      queued.length > 0 ||
      // Claude's own auto-compact is off: this person doesn't want compaction they didn't ask for.
      (record.provider === 'claude' &&
        used?.kind === 'report' &&
        used.autoCompactAtTokens === undefined)
    ) {
      return false
    }
    const work = retainedStructuredAgentSessionWork(context, sessionId)
    return !structuredAgentSessionChildHasOpenWork(work, await work.currentWork())
  }

  const compact = async (sessionId: string): Promise<void> => {
    const context = ctx()
    const result = await host.conversationCommand(IDLE_COMPACTION_CALLER, {
      envelope: {
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID, context.now()),
        expectedRuntimeFence: structuredAgentSessionConversationFence(
          context.deps.store,
          sessionId
        ),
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

  const schedule = (
    sessionId: string,
    turnId: string,
    clock: AgentSessionPromptCacheClock | null,
    target: IdleCompactionTarget
  ) => {
    const due = enabled() ? idleCompactionDue(clock, target) : null
    if (!due || tooLate(due.expiresAt)) {
      return
    }
    const armed = conversation(sessionId)
    const wanted = () => enabled() && !tooLate(due.expiresAt) && conversation(sessionId) === armed
    const fire = async () => {
      timers.delete(sessionId)
      try {
        // Ask again after the reads: the chat, the setting or the host may have moved meanwhile.
        if (!wanted() || !(await stillIdle(sessionId, turnId)) || !wanted()) {
          return
        }
        // Before sending: the compaction may start running before the send returns.
        if (!ctx().sessions.get(sessionId)?.child) {
          releaseAfter.set(sessionId, 'sent')
        }
        await compact(sessionId)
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
    if (!enabled()) {
      return
    }
    const record = ctx().deps.store.getRecord(sessionId)
    const target: IdleCompactionTarget = {
      provider: record?.provider,
      isBotChat: isBotChat(record)
    }
    const adapterClock = ctx().deps.adapter.promptCacheClock?.(sessionId) ?? null
    if (target.provider !== 'antigravity') {
      schedule(sessionId, turnId, adapterClock, target)
      return
    }
    if (!target.isBotChat) {
      return
    }
    if (adapterClock) {
      schedule(sessionId, turnId, adapterClock, target)
      return
    }
    const token = (armTokens.get(sessionId) ?? 0) + 1
    armTokens.set(sessionId, token)
    void ctx()
      .conversation(sessionId)
      .then(({ journal }) => journal.reads.newestTurn())
      .then((turn) => {
        if (
          disposed ||
          armTokens.get(sessionId) !== token ||
          !enabled() ||
          turn?.turnId !== turnId ||
          turn.state !== 'completed'
        ) {
          return
        }
        const contextTokens = turnContextTokens(turn.contextUsage?.used)
        if (contextTokens === null) {
          return
        }
        schedule(
          sessionId,
          turnId,
          { requestedAt: turn.completedAt ?? ctx().now(), ttlMs: 0, contextTokens },
          target
        )
      })
      .catch((error: unknown) =>
        warn('idle compaction could not read context usage', sessionId, error)
      )
  }

  const unsubscribe = host.subscribeTurnCompletions({
    id: 'host-idle-compaction',
    emit: (event) => {
      if (event.type !== 'completion') {
        return
      }
      const { sessionId, turnId, outcome, awaitingUser } = event.completion
      cancel(sessionId)
      if (outcome === 'success' && !awaitingUser) {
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
    dispose: () => {
      disposed = true
      unsubscribe()
      timers.forEach((timer) => clearTimeout(timer))
      timers.clear()
      armTokens.clear()
      releaseAfter.clear()
    }
  }
}
