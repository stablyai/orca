// Compact a long idle chat before its prompt cache expires, as Claude Code does in a terminal:
// one-hour caches only, from the configured size (200k by default), at 90% of the cache's life.

import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { retainedStructuredAgentSessionWork } from '../delivery/structured-agent-session-outgrown-retirement'
import { structuredAgentSessionChildHasOpenWork } from '../termination/structured-agent-session-idle-sweep'
import { agentSessionConversationCommandFields } from '../../../../shared/agent-session/conversation-context/agent-session-conversation-command'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { randomUUID } from 'node:crypto'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { agentSessionAccountHomesEqual } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { DEFAULT_NATIVE_CHAT_IDLE_COMPACTION_MIN_TOKENS } from '../../../../shared/native-chat/settings/native-chat-idle-compaction'

const ONE_HOUR_MS = 60 * 60_000
// A timer that wakes late (after sleep) must still leave time to resume a stopped agent.
const LATEST_START_BEFORE_EXPIRY_MS = 2 * 60_000
const IDLE_COMPACTION_CALLER = { callerKey: 'trusted-local:idle-compaction' }

/** The main thread's prompt cache as its last request left it; it lives from `requestedAt`. */
export type AgentSessionPromptCacheClock = {
  requestedAt: number
  ttlMs: number
  contextTokens: number
}

export function idleCompactionDue(
  clock: AgentSessionPromptCacheClock | null,
  minTokens: number = DEFAULT_NATIVE_CHAT_IDLE_COMPACTION_MIN_TOKENS
): { dueAt: number; expiresAt: number } | null {
  if (!clock || clock.ttlMs !== ONE_HOUR_MS || clock.contextTokens < minTokens) {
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
  // Agents started only to compact: let go once that compaction has run.
  const releaseAfter = new Map<string, 'sent' | 'running'>()
  let disposed = false
  const enabled = () => !disposed && ctx().deps.idleCompaction?.enabled() === true
  const minTokens = () =>
    ctx().deps.idleCompaction?.minTokens?.() ?? DEFAULT_NATIVE_CHAT_IDLE_COMPACTION_MIN_TOKENS
  const cacheClock = (sessionId: string) => ctx().deps.adapter.promptCacheClock?.(sessionId) ?? null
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

  const stillIdle = async (sessionId: string, turnId: string): Promise<boolean> => {
    const context = ctx()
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
      (used?.kind === 'report' && used.autoCompactAtTokens === undefined)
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

  const arm = (sessionId: string, turnId: string) => {
    const armedClock = cacheClock(sessionId)
    const armedDue = enabled() ? idleCompactionDue(armedClock, minTokens()) : null
    if (!armedDue || tooLate(armedDue.expiresAt)) {
      return
    }
    const armed = conversation(sessionId)
    // Live agents' clocks forget compactions Orca didn't send; stopped agents keep the armed clock.
    const stillDue = () =>
      idleCompactionDue(
        ctx().sessions.get(sessionId)?.child ? cacheClock(sessionId) : armedClock,
        minTokens()
      )?.expiresAt === armedDue.expiresAt
    const wanted = () =>
      enabled() && !tooLate(armedDue.expiresAt) && conversation(sessionId) === armed && stillDue()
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
    const timer = setTimeout(() => void fire(), Math.max(0, armedDue.dueAt - ctx().now()))
    timer.unref?.()
    timers.set(sessionId, timer)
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
      releaseAfter.clear()
    }
  }
}
