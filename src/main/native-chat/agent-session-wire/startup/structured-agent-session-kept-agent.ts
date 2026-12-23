import { CodexKeptWorkActiveError } from '../../../codex/app-server/shared-servers/codex-shared-server-kept-runs'
import { sharedCodexServerPool } from '../../../codex/app-server/shared-servers/codex-shared-server-pool'
import {
  keptProviderRelayUnreachableErrorWithin,
  providerRelayRebinding
} from '../../../provider-relay/provider-relay-kept-rebind'
import {
  hasAttachedProviderRelay,
  providerRelayRunLiveness,
  withProviderRelayRebind
} from '../../../provider-relay/app-provider-relays'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import { settleGoneStructuredAgentSessionGeneration } from '../host/structured-agent-session-conversation-open'
import type { StructuredAgentSessionResumeOutcome } from './structured-agent-session-agent-start'
import { forgetIdleProviderRelayRunVerdict } from '../../../provider-relay/provider-relay-launch-inventory'
import { providerRelayPlacementLogFields } from '../../../provider-relay/provider-relay-placed-records'

/** `gone`: the kept agent ended before it could be reattached, so the chat was cut after all. */
export type KeptAgentRebind = 'attached' | 'unresolved' | 'gone'

type StartKeptAgent = (
  context: StructuredAgentSessionAttachContext,
  sessionId: string
) => Promise<StructuredAgentSessionResumeOutcome>

/** Reattaches the agent the terminal host kept running for this chat while Orca was closed. */
export async function rebindKeptStructuredAgentSessionAgent(
  open: (sessionId: string, check?: () => void) => Promise<unknown>,
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  start: StartKeptAgent,
  passive?: () => boolean
): Promise<KeptAgentRebind> {
  const { store } = context.deps
  const closed = new Error('Chat closed during reconnect')
  let entering = true
  const isClosed = () => store.readOnly === false && store.isSessionExplicitlyClosed(sessionId)
  const check = () => {
    if (passive ? entering && !passive() : isClosed()) {
      throw closed
    }
  }
  try {
    const guarded: StructuredAgentSessionAttachContext = {
      ...context,
      serialize: (id, step) =>
        context.serialize(id, () => {
          if (entering) {
            check()
            entering = false
          }
          return step()
        })
    }
    return await rebind(open, guarded, sessionId, start, check)
  } catch (error) {
    if (error === closed) {
      return 'unresolved'
    }
    throw error
  } finally {
    // A chat that never opened has no retry or close to clear its undecided run; its next open asks.
    if (!context.sessions.has(sessionId)) {
      forgetIdleProviderRelayRunVerdict(sessionId)
    }
  }
}

async function rebind(
  open: (sessionId: string, check?: () => void) => Promise<unknown>,
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  start: StartKeptAgent,
  check: () => void
): Promise<KeptAgentRebind> {
  const outcome = await withProviderRelayRebind(sessionId, async () => {
    await open(sessionId, check)
    return start(context, sessionId)
  })
  check()
  if (hasAttachedProviderRelay(sessionId)) {
    return 'attached'
  }
  const record = context.deps.store.getRecord(sessionId)
  if (!outcome.ok) {
    context.deps.logger.warn('reattaching a kept chat agent failed', {
      scope: 'relay-rebind',
      sessionId,
      code: outcome.refusal.code,
      message: outcome.refusal.message,
      ...(outcome.refusal.details ? { details: outcome.refusal.details } : {}),
      ...providerRelayPlacementLogFields(record)
    })
  }
  // Only its daemon start's word (or proof) ends the run, never what this app's maps hold: an
  // abandoned rebind's agent (handed back at quit) is listed again and stays unresolved.
  if (record && (await providerRelayRunLiveness(record, { fresh: true })) !== 'gone') {
    return 'unresolved'
  }
  // Open skipped settling the last run's turn while the agent was kept; it ended, so settle now.
  const session = context.sessions.get(sessionId)
  if (session && !session.child) {
    await context.serialize(sessionId, async () => {
      check()
      if (context.sessions.get(sessionId) !== session || session.child) {
        return
      }
      const pending = await settleGoneStructuredAgentSessionGeneration(
        context.deps,
        sessionId,
        session
      )
      context.trackPendingGoneRunRepair?.(sessionId, pending)
    })
  }
  return 'gone'
}

export function restoreKeptChatAfterRefusal(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  startedFor: string | undefined,
  attemptId: string,
  signal: AbortSignal,
  error: unknown,
  start: StartKeptAgent
): void {
  if (startedFor === undefined) {
    return
  }
  const held = keptProviderRelayUnreachableErrorWithin(error)
  const session = context.sessions.get(sessionId)
  const flight = context.runtimeState.startFlights.get(sessionId)
  if (
    !(held instanceof CodexKeptWorkActiveError) ||
    !session ||
    session.child ||
    !flight ||
    flight.attemptId !== attemptId
  ) {
    return
  }
  const restore = context.runtimeState.acquireAborts.begin(sessionId)
  const current = () =>
    !restore.signal.aborted &&
    !signal.aborted &&
    context.sessions.get(sessionId) === session &&
    !session.child &&
    !context.runtimeState.startFlights.has(sessionId) &&
    sharedCodexServerPool().canPassivelyRestore(sessionId, held.run)
  void context.tasks.trackAttach(
    flight.outcome
      .then(async () => {
        if (!current() || providerRelayRebinding(sessionId)) {
          return
        }
        await rebindKeptStructuredAgentSessionAgent(
          async () => session,
          context,
          sessionId,
          start,
          current
        )
      })
      .catch(() => {})
      .finally(restore.end)
  )
}
