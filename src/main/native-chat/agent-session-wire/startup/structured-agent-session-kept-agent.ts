import { CodexKeptWorkActiveError } from '../../../codex/app-server/shared-servers/codex-shared-server-kept-runs'
import { sharedCodexServerPool } from '../../../codex/app-server/shared-servers/codex-shared-server-pool'
import {
  keptProviderRelayAttachTimedOut,
  keptProviderRelayUnreachableErrorWithin,
  providerRelayRebinding
} from '../../../provider-relay/provider-relay-kept-rebind'
import {
  hasAttachedProviderRelay,
  providerRelayRunLiveness,
  withProviderRelayRebind
} from '../../../provider-relay/app-provider-relays'
import { agentSessionRunPlacement } from '#shared/agent-session/lifecycle/agent-session-run-placement'
import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import { readBackgroundStartHold } from '../../../runtime/agent-session/records/agent-session-background-start-hold'
import { settleGoneStructuredAgentSessionGeneration } from '../host/structured-agent-session-conversation-open'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionResumeOutcome } from './structured-agent-session-agent-start'
import {
  forgetIdleProviderRelayRunVerdict,
  keptProviderRelay
} from '../../../provider-relay/provider-relay-launch-inventory'
import { providerRelayPlacementLogFields } from '../../../provider-relay/provider-relay-placed-records'

/** `gone`: the kept agent ended before it could be reattached, so the chat was cut after all.
 *  `failed`: the agent was reached but its open failed, so the chat's next send tries again.
 *  `timed-out`: still unresolved, and only because its attach got no answer in time. */
export type KeptAgentRebind = 'attached' | 'unresolved' | 'timed-out' | 'failed' | 'gone'

/** `busy`: another start or reattach decides the chat. `superseded`: it closed or changed meanwhile. */
type KeptAgentRetry = KeptAgentRebind | 'busy' | 'superseded'

export type RetryKeptAgent = (
  sessionId: string,
  open: StructuredAgentSessionHostSession,
  wanted: () => boolean
) => Promise<KeptAgentRetry>

type StartKeptAgent = (
  context: StructuredAgentSessionAttachContext,
  sessionId: string
) => Promise<StructuredAgentSessionResumeOutcome>

/** Nobody asked for a reattach, and it reads the chat's folder, which would start a stopped distro. */
async function mustWaitForDistro(
  { deps }: StructuredAgentSessionAttachContext,
  sessionId: string
): Promise<boolean> {
  return (await readBackgroundStartHold(deps, sessionId, 'relay-rebind')) !== null
}

/** Return waiting agent mail to its mailbox once kept-agent reattach gives up. */
export async function returnWaitingMail(session: StructuredAgentSessionHostSession): Promise<void> {
  if (session.journal.locked) {
    return
  }
  const ids = (await session.journal.queuedMessages.list())
    .filter(
      (card) =>
        card.state === 'waiting' &&
        card.holdReason === null &&
        orchestrationMailNotice(card.body.from) !== null
    )
    .map((card) => card.messageId)
  if (ids.length > 0) {
    await session.journal.queuedMessages.withdraw(ids, undefined, true)
  }
}

/** Reattaches the agent the terminal host kept running for this chat while Orca was closed. */
export async function rebindKeptStructuredAgentSessionAgent(
  open: (sessionId: string) => Promise<unknown>,
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  start: StartKeptAgent
): Promise<KeptAgentRebind> {
  try {
    return await rebind(open, context, sessionId, start)
  } finally {
    // A chat that never opened has no retry or close to clear its undecided run; its next open asks.
    if (!context.sessions.has(sessionId)) {
      forgetIdleProviderRelayRunVerdict(sessionId)
    }
  }
}

async function rebind(
  open: (sessionId: string) => Promise<unknown>,
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  start: StartKeptAgent
): Promise<KeptAgentRebind> {
  const awaitRun = (): boolean => {
    const waiting = context.sessions.get(sessionId)
    return !!waiting && !waiting.child && context.awaitKeptRun?.(sessionId, waiting) === true
  }
  const listed = keptProviderRelay(sessionId)
  const waits = await mustWaitForDistro(context, sessionId)
  // Closed during that check: its agent went with it, and nothing opens the chat again.
  if (
    context.deps.store.isSessionExplicitlyClosed(sessionId) ||
    (listed && !keptProviderRelay(sessionId) && !context.sessions.has(sessionId))
  ) {
    return 'unresolved'
  }
  if (waits) {
    await open(sessionId)
  }
  const outcome = waits
    ? null
    : await withProviderRelayRebind(sessionId, async () => {
        await open(sessionId)
        return start(context, sessionId)
      })
  if (hasAttachedProviderRelay(sessionId)) {
    return 'attached'
  }
  const record = context.deps.store.getRecord(sessionId)
  if (outcome && !outcome.ok) {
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
  const live = record ? await providerRelayRunLiveness(record, { fresh: true }) : 'gone'
  if (live !== 'gone') {
    // Undecided again, its daemon start is asked again instead.
    const failed = live === 'kept' && outcome && !outcome.ok && outcome.childPublished
    if (failed || !awaitRun()) {
      await context.serialize(sessionId, async () => {
        const waiting = context.sessions.get(sessionId)
        if (waiting) {
          await returnWaitingMail(waiting)
        }
      })
    }
    if (failed) {
      return 'failed'
    }
    return keptProviderRelayAttachTimedOut(keptProviderRelay(sessionId)?.info.relayId)
      ? 'timed-out'
      : 'unresolved'
  }
  // Open skipped settling the last run's turn while the agent was kept; it ended, so settle now.
  const session = context.sessions.get(sessionId)
  if (session && !session.child) {
    await context.serialize(sessionId, async () => {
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

class KeptChatRestoreSupersededError extends Error {}

/** The same for a chat already open: nothing starts once `current` no longer holds in its lane. */
function rebindOpenKeptAgent(
  session: StructuredAgentSessionHostSession,
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  current: () => boolean,
  start: StartKeptAgent
): Promise<KeptAgentRebind> {
  let entering = true
  return rebindKeptStructuredAgentSessionAgent(
    async () => session,
    {
      ...context,
      serialize: (id, step) =>
        context.serialize(id, () => {
          if (entering && !current()) {
            throw new KeptChatRestoreSupersededError('kept chat restore superseded')
          }
          entering = false
          return step()
        })
    },
    sessionId,
    start
  )
}

/** Whether the chat still belongs to its last run: a `/clear` or a switched agent moved it on. */
function lastRunCurrent(record: AgentSessionRecord | null): boolean {
  const run = record && agentSessionRunPlacement(record)
  return (
    run?.kind === 'relayed' &&
    (run.launchFence ?? run.fence) >
      Math.max(
        record?.providerContextBoundary?.afterFence ?? 0,
        record?.providerSwitchedAtFence ?? 0
      )
  )
}

/** The launch reattach of an open chat once more, now that its daemon says the agent still runs. */
export async function retryKeptStructuredAgentSessionAgent(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  wanted: () => boolean,
  start: StartKeptAgent
): Promise<KeptAgentRetry> {
  // `busy` keeps the chat waiting without using up one of its tries.
  if (await mustWaitForDistro(context, sessionId)) {
    return 'busy'
  }
  const { startFlights, acquireAborts } = context.runtimeState
  const starting = () => startFlights.has(sessionId) || acquireAborts.has(sessionId)
  if (providerRelayRebinding(sessionId) || starting()) {
    return 'busy'
  }
  const current = () =>
    wanted() &&
    context.sessions.get(sessionId) === session &&
    !session.child &&
    !starting() &&
    lastRunCurrent(context.deps.store.getRecord(sessionId)) &&
    !context.deps.store.isSessionExplicitlyClosed(sessionId)
  if (!current()) {
    return 'superseded'
  }
  try {
    return await rebindOpenKeptAgent(session, context, sessionId, current, start)
  } catch (error) {
    if (error instanceof KeptChatRestoreSupersededError) {
      return starting() ? 'busy' : 'superseded'
    }
    throw error
  }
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
        await rebindOpenKeptAgent(session, context, sessionId, current, start)
      })
      .catch(() => {})
      .finally(restore.end)
  )
}
