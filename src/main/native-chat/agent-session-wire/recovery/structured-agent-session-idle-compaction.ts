// Compact a long chat that went idle while its prompt cache is still warm, so the next message
// re-caches a summary instead of the whole conversation. Same rules as Claude Code's own idle
// compaction in a terminal: one-hour caches only, from 200k tokens, at 90% of the cache's life.

import type { AgentSessionPromptCacheClock } from '../../../../shared/agent-session/conversation-context/agent-session-prompt-cache'
import type { StructuredAgentSessionTurnCompletionSubscriber } from '../observations/structured-agent-session-turn-completion-feed'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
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

export const IDLE_COMPACTION_MIN_CONTEXT_TOKENS = 200_000
const ONE_HOUR_CACHE_MS = 60 * 60_000
const DUE_SHARE_OF_CACHE_LIFE = 0.9
// A timer that wakes late (after sleep) must still leave time to resume a stopped agent.
const LATEST_START_BEFORE_EXPIRY_MS = 2 * 60_000

export type StructuredAgentSessionIdleCompactionDeps = {
  subscribe: (subscriber: StructuredAgentSessionTurnCompletionSubscriber) => () => void
  clock: (sessionId: string) => AgentSessionPromptCacheClock | null
  enabled: () => boolean
  /** The conversation the cache belongs to: its agent, options (the model), provider session and
   *  last /clear. A cache is per model, and a cleared or switched chat has nothing to compact. */
  conversation: (sessionId: string) => string | null
  /** Nothing ran, waits, or was queued in the chat since this turn ended. */
  stillIdle: (sessionId: string, turnId: string) => Promise<boolean>
  /** No agent is running for the chat, so compacting starts one. */
  atRest: (sessionId: string) => boolean
  /** Throws when the compaction was refused or not confirmed. */
  compact: (sessionId: string) => Promise<void>
  /** Stops an agent nobody is viewing, as idle stop would. */
  release: (sessionId: string) => Promise<void>
  now: () => number
  logger: StructuredAgentSessionLogger
}

/** When an idle compaction for a turn that left this cache should run, or null when it shouldn't. */
export function idleCompactionDue(
  clock: AgentSessionPromptCacheClock | null
): { dueAt: number; expiresAt: number } | null {
  if (
    !clock ||
    clock.ttlMs !== ONE_HOUR_CACHE_MS ||
    clock.contextTokens < IDLE_COMPACTION_MIN_CONTEXT_TOKENS
  ) {
    return null
  }
  return {
    dueAt: clock.requestedAt + clock.ttlMs * DUE_SHARE_OF_CACHE_LIFE,
    expiresAt: clock.requestedAt + clock.ttlMs
  }
}

export class StructuredAgentSessionIdleCompaction {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Agents started only to compact: let go once that compaction has run. */
  private readonly releaseAfter = new Map<string, 'sent' | 'running'>()
  private unsubscribe: (() => void) | null = null
  private disposed = false

  constructor(private readonly deps: StructuredAgentSessionIdleCompactionDeps) {}

  start(): void {
    this.unsubscribe = this.deps.subscribe({
      id: 'host-idle-compaction',
      emit: (event) => {
        if (event.type !== 'completion') {
          return
        }
        const { sessionId, turnId, outcome, awaitingUser } = event.completion
        this.cancel(sessionId)
        if (outcome === 'success' && !awaitingUser) {
          this.arm(sessionId, turnId)
        }
      },
      onObserved: (sessionId, running) => {
        if (running) {
          this.cancel(sessionId)
        }
        this.observeReleased(sessionId, running)
      },
      // Idle stop closes chats too, so a close keeps the timer; there is nothing left to release.
      onClosed: (sessionId) => this.releaseAfter.delete(sessionId)
    })
  }

  dispose(): void {
    this.disposed = true
    this.unsubscribe?.()
    this.unsubscribe = null
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.releaseAfter.clear()
  }

  private cancel(sessionId: string): void {
    clearTimeout(this.timers.get(sessionId))
    this.timers.delete(sessionId)
  }

  private arm(sessionId: string, turnId: string): void {
    if (!this.deps.enabled()) {
      return
    }
    const due = idleCompactionDue(this.deps.clock(sessionId))
    if (!due || this.tooLate(due.expiresAt)) {
      return
    }
    const conversation = this.deps.conversation(sessionId)
    const timer = setTimeout(
      () => void this.fire(sessionId, turnId, due.expiresAt, conversation),
      Math.max(0, due.dueAt - this.deps.now())
    )
    timer.unref?.()
    this.timers.set(sessionId, timer)
  }

  private tooLate(expiresAt: number): boolean {
    return this.deps.now() > expiresAt - LATEST_START_BEFORE_EXPIRY_MS
  }

  private async fire(
    sessionId: string,
    turnId: string,
    expiresAt: number,
    conversation: string | null
  ): Promise<void> {
    this.timers.delete(sessionId)
    const wanted = () =>
      !this.disposed &&
      this.deps.enabled() &&
      !this.tooLate(expiresAt) &&
      this.deps.conversation(sessionId) === conversation
    try {
      // Ask again after the reads: the chat, the setting or the host may have moved meanwhile.
      if (!wanted() || !(await this.deps.stillIdle(sessionId, turnId)) || !wanted()) {
        return
      }
      // Before sending: the compaction may start running before the send returns.
      if (this.deps.atRest(sessionId)) {
        this.releaseAfter.set(sessionId, 'sent')
      }
      await this.deps.compact(sessionId)
    } catch (error) {
      this.releaseAfter.delete(sessionId)
      this.deps.logger.warn('idle compaction was not sent', {
        scope: 'idle-compaction',
        sessionId,
        error
      })
    }
  }

  private observeReleased(sessionId: string, running: boolean): void {
    const state = this.releaseAfter.get(sessionId)
    if (state === 'sent' && running) {
      this.releaseAfter.set(sessionId, 'running')
    } else if (state === 'running' && !running) {
      this.releaseAfter.delete(sessionId)
      void this.deps.release(sessionId).catch((error: unknown) =>
        this.deps.logger.warn('idle compaction could not release the agent', {
          scope: 'idle-compaction',
          sessionId,
          error
        })
      )
    }
  }
}

const IDLE_COMPACTION_CALLER = { callerKey: 'trusted-local:idle-compaction' }

/** Reads the host lazily: it starts while the host is still being built. */
export function startStructuredAgentSessionIdleCompaction(
  hostContext: () => StructuredAgentSessionMutationContext,
  host: Pick<
    StructuredAgentSessionHost,
    'subscribeTurnCompletions' | 'conversationCommand' | 'releaseIdleSession'
  >
): StructuredAgentSessionIdleCompaction {
  let built: StructuredAgentSessionMutationContext | undefined
  const mutationContext = () => (built ??= hostContext())
  const deps = () => mutationContext().deps
  const compaction = new StructuredAgentSessionIdleCompaction({
    subscribe: host.subscribeTurnCompletions,
    clock: (sessionId) => deps().adapter.promptCacheClock?.(sessionId) ?? null,
    enabled: () => deps().idleCompaction?.enabled() === true,
    conversation: (sessionId) => {
      const record = deps().store.getRecord(sessionId)
      return record
        ? JSON.stringify([
            record.provider,
            record.options,
            agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.nativeId,
            record.providerContextBoundary?.operationId
          ])
        : null
    },
    stillIdle: async (sessionId, turnId) => {
      const context = mutationContext()
      const { store, usageLimitAutoContinue } = context.deps
      const record = store.getRecord(sessionId)
      // A resumed agent runs on the account selected now; another account can't read this cache.
      const launchHome =
        context.sessions.get(sessionId)?.child || !record || !context.deps.launchAccountHome
          ? undefined
          : await context.deps.launchAccountHome(record, 'identity')
      if (
        !record ||
        (launchHome &&
          record.launchedAccount &&
          JSON.stringify(launchHome) !== JSON.stringify(record.launchedAccount.accountHome)) ||
        store.isSessionExplicitlyClosed(sessionId) ||
        usageLimitAutoContinue?.isWorkspaceAsleep(
          record.location.workspaceId,
          record.location.executionHostId
        ) === true
      ) {
        return false
      }
      const { journal } = await context.conversation(sessionId)
      const [turn, pending, queued] = await Promise.all([
        journal.reads.newestTurn(),
        journal.reads.pendingSubmissions(),
        journal.queuedMessages.waitingCount() ??
          journal.queuedMessages.list().then((cards) => cards.length)
      ])
      const used = turn?.contextUsage?.used
      if (
        turn?.turnId !== turnId ||
        turn.state !== 'completed' ||
        pending.length > 0 ||
        queued > 0 ||
        // Claude's own auto-compact is off: this person doesn't want compaction they didn't ask for.
        (used?.kind === 'report' && used.autoCompactAtTokens === undefined)
      ) {
        return false
      }
      const work = retainedStructuredAgentSessionWork(context, sessionId)
      return !structuredAgentSessionChildHasOpenWork(work, await work.currentWork())
    },
    atRest: (sessionId) => !mutationContext().sessions.get(sessionId)?.child,
    compact: async (sessionId) => {
      const context = mutationContext()
      const fields = agentSessionConversationCommandFields('compact')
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
            fields
          })
        },
        command: 'compact',
        idle: true
      })
      // An unconfirmed handover may still run; only a refusal leaves no compaction to release after.
      const refusal = !result.ok
        ? result.refusal.message
        : result.value.state === 'completed'
          ? result.value.error
          : undefined
      if (refusal) {
        throw new Error(refusal)
      }
    },
    release: (sessionId) => host.releaseIdleSession(sessionId),
    now: () => mutationContext().now(),
    logger: {
      warn: (...args) => deps().logger.warn(...args),
      error: (...args) => deps().logger.error(...args)
    }
  })
  compaction.start()
  return compaction
}
