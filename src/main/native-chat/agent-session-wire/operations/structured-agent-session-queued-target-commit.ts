import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionFailureFact,
  type AgentSessionAgentSwitchFailureCause
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { isAgentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  restoreJournalSqlFailure,
  type JournalWriterSettled
} from '../../agent-session-journal/journal-sql-failure'
import { resettleOpenStructuredAgentSessionConversation } from '../host/structured-agent-session-conversation-open'
import { clearMatchingStagedTargetOnSwitchFailure } from './structured-agent-session-target-selection'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import {
  commitProviderSwitchOnRecord,
  type createHostProviderSwitchHooks,
  hostSupportsTargetAgent,
  sessionOwesWorkForProviderSwitch,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'
import {
  filterSupportedSwitchOptions,
  providerDisplayName,
  queuedPickApprovalRefusal,
  queuedPickPermissionMode
} from './structured-agent-session-provider-handoff'

class QueuedSwitchFailure extends Error {
  constructor(readonly causeCode?: AgentSessionAgentSwitchFailureCause) {
    super(causeCode ?? 'failed')
  }
}

function switchLookupFailureCause(error: unknown): AgentSessionAgentSwitchFailureCause | undefined {
  if (error instanceof QueuedSwitchFailure) {
    return error.causeCode
  }
  const r = isAgentSessionRefusalError(error) ? error.refusal : undefined
  if (r?.code === 'structured_agent_session_unsupported') {
    return 'unavailable'
  }
  return r?.code === 'agent_session_operation_invalid' && r.details?.reason === 'notSignedIn'
    ? 'noAccount'
    : undefined
}

export async function resolveQueuedStructuredAgentSessionTarget(
  context: ProviderSwitchHostContext,
  sessionId: string,
  target: StructuredAgentSessionTargetSelection
): Promise<AgentSessionAccountHome | null> {
  const record = context.deps.store.getRecord(sessionId)
  if (!record || target.agent === record.provider) {
    return null
  }
  if (!hostSupportsTargetAgent(context.deps, record, target.agent)) {
    throw new QueuedSwitchFailure('unavailable')
  }
  const resolveHome = context.deps.resolveSwitchAccountHome
  if (!resolveHome) {
    throw new QueuedSwitchFailure('noAccount')
  }
  try {
    const mode = queuedPickPermissionMode(
      target.agent,
      target.permissionMode,
      record.permissionMode
    )
    return await resolveHome(target.agent, record, mode)
  } catch (error) {
    throw new QueuedSwitchFailure(switchLookupFailureCause(error))
  }
}

async function failSwitch(
  ctx: ProviderSwitchHostContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  record: AgentSessionRecord,
  submission: AgentJournalSubmission,
  toAgent: StructuredAgentId,
  cause?: AgentSessionAgentSwitchFailureCause
): Promise<'continue'> {
  await clearMatchingStagedTargetOnSwitchFailure(ctx, sessionId, record, toAgent)
  const fence = record.lease.runtimeFence
  const agentName = tuiAgentDisplayName(record.provider) ?? providerDisplayName(record.provider)
  const words = agentSessionFailureWords(
    agentSessionFailureFact('agentSwitchFailed', {
      ...(cause ? { agentSwitch: { toAgent, cause } } : {}),
      neverReachedAgent: true
    }),
    { agentName, surface: 'rejection' }
  )
  if (submission.queuedMessageId !== undefined) {
    await session.journal.resolveDispatch({
      clientMessageId: submission.clientMessageId,
      fence,
      state: 'rejected',
      ...words
    })
    return 'continue'
  }
  const select = { only: { clientMessageId: submission.clientMessageId, fence: submission.fence } }
  const commit = await session.journal.write({
    kind: 'hold-unsent',
    fence,
    hold: { cause: 'chatClosed', select, returned: words }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hold-unsent returns the settled newest sequence or writer failure.
  const result = commit.value as JournalWriterSettled<number | null>
  if ('failure' in result) {
    throw restoreJournalSqlFailure(result.failure)
  }
  return 'continue'
}

type SettledLookup =
  | { state: 'resolved'; accountHome: AgentSessionAccountHome | null }
  | { state: 'failed'; cause?: AgentSessionAgentSwitchFailureCause }

type SwitchLookup = {
  flightKey: string
  clientMessageId: string
  session: StructuredAgentSessionHostSession
} & ({ state: 'pending' } | SettledLookup)

function refusalFor(
  ctx: ProviderSwitchHostContext,
  record: AgentSessionRecord,
  agent: StructuredAgentId
): AgentSessionAgentSwitchFailureCause | undefined {
  if (queuedPickApprovalRefusal(agent, record)) {
    return 'approvals'
  }
  return hostSupportsTargetAgent(ctx.deps, record, agent) ? undefined : 'unavailable'
}

export function createHostSwitchHandoverHooks(
  input: Parameters<typeof createHostProviderSwitchHooks>[0] & {
    wakeDelivery: (sessionId: string) => void
  }
) {
  const lookups = new Map<string, SwitchLookup>()
  const inFlight = new WeakMap<StructuredAgentSessionHostSession, Map<string, Promise<void>>>()
  let disposed = false
  const wakeIfCurrent = (sessionId: string, session: StructuredAgentSessionHostSession): void => {
    if (!disposed && input.sessions.get(sessionId) === session) {
      void input
        .serialize(sessionId, async () => {
          if (!disposed && input.sessions.get(sessionId) === session) {
            input.wakeDelivery(sessionId)
          }
        })
        .catch(() => {})
    }
  }
  const getContext = (): ProviderSwitchHostContext => ({
    ...input,
    readChildWork: input.clientDelivery.readChildWork,
    childWorkOpen: input.clientDelivery.childWorkOpen,
    readStopping: input.clientDelivery.readStopping,
    publish: (id, journal) => input.clientDelivery.subscribers.publish(id, journal),
    publishWorkChanged: (id) => input.clientDelivery.publishGenerationEnded(id),
    now: () => input.deps.now?.() ?? Date.now()
  })
  const startLookup = (
    ctx: ProviderSwitchHostContext,
    sessionId: string,
    session: StructuredAgentSessionHostSession,
    clientMessageId: string,
    target: StructuredAgentSessionTargetSelection,
    flightKey: string
  ): 'stop' => {
    lookups.set(sessionId, { state: 'pending', flightKey, clientMessageId, session })
    const flights = inFlight.get(session) ?? new Map<string, Promise<void>>()
    inFlight.set(session, flights)
    if (!flights.has(flightKey)) {
      const settle = (next: SettledLookup) => {
        const cur = lookups.get(sessionId)
        if (cur?.state === 'pending' && cur.session === session && cur.flightKey === flightKey) {
          lookups.set(sessionId, { ...cur, ...next })
          wakeIfCurrent(sessionId, session)
        }
      }
      const flight = resolveQueuedStructuredAgentSessionTarget(ctx, sessionId, target)
        .then(
          (accountHome) => settle({ state: 'resolved', accountHome }),
          (err: unknown) => settle({ state: 'failed', cause: switchLookupFailureCause(err) })
        )
        .finally(() => {
          if (flights.get(flightKey) === flight) {
            flights.delete(flightKey)
          }
        })
      flights.set(flightKey, flight)
    }
    return 'stop'
  }
  return {
    switchForSubmission: async (
      sessionId: string,
      submission: AgentJournalSubmission
    ): Promise<'ready' | 'stop' | 'continue'> => {
      const target = submission.targetSelection
      const released =
        input.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
      const session = target && released ? input.sessions.get(sessionId) : undefined
      let record = session ? input.deps.store.getRecord(sessionId) : null
      if (!target || !session || !record || target.agent === record.provider) {
        return 'ready'
      }
      const ctx = getContext()
      if (!session.child && record.lease.unreconciled && ctx.reconcileLeases) {
        await ctx.reconcileLeases(sessionId)
        await resettleOpenStructuredAgentSessionConversation(ctx.deps, sessionId, session)
        const current = (await session.journal.reads.input({ kind: 'first-queued' })).submission
        if (current?.clientMessageId !== submission.clientMessageId) {
          return 'continue'
        }
        record = ctx.deps.store.getRecord(sessionId)
        if (!record || target.agent === record.provider) {
          return 'ready'
        }
      }
      if (await sessionOwesWorkForProviderSwitch(ctx, sessionId, session)) {
        return 'stop'
      }
      const initialRefusal = refusalFor(ctx, record, target.agent)
      if (initialRefusal) {
        if (lookups.get(sessionId)?.clientMessageId === submission.clientMessageId) {
          lookups.delete(sessionId)
        }
        return failSwitch(ctx, sessionId, session, record, submission, target.agent, initialRefusal)
      }
      const mode = queuedPickPermissionMode(
        target.agent,
        target.permissionMode,
        record.permissionMode
      )
      const flightKey = `${sessionId}:${target.agent}:${mode ?? ''}`
      const existing = lookups.get(sessionId)
      if (
        existing?.session !== session ||
        existing.clientMessageId !== submission.clientMessageId ||
        existing.flightKey !== flightKey
      ) {
        return startLookup(ctx, sessionId, session, submission.clientMessageId, target, flightKey)
      }
      if (existing.state === 'pending') {
        return 'stop'
      }
      if (existing.state === 'failed' || !existing.accountHome) {
        lookups.delete(sessionId)
        const cause = existing.state === 'failed' ? existing.cause : 'noAccount'
        return failSwitch(ctx, sessionId, session, record, submission, target.agent, cause)
      }
      if (session.child) {
        await ctx.stopAgent(sessionId, { cause: 'evict', resting: true })
      }
      const latest = ctx.deps.store.getRecord(sessionId)
      if (
        !latest ||
        latest.rewind?.phase === 'prepared' ||
        latest.rewind?.phase === 'provider-succeeded' ||
        session.child !== null ||
        latest.lease.ownerProcess !== null ||
        latest.lease.claimStatus !== 'released' ||
        (await sessionOwesWorkForProviderSwitch(ctx, sessionId, session))
      ) {
        return 'stop'
      }
      if (target.agent === latest.provider) {
        lookups.delete(sessionId)
        return 'ready'
      }
      const latestRefusal = refusalFor(ctx, latest, target.agent)
      if (latestRefusal) {
        lookups.delete(sessionId)
        return failSwitch(ctx, sessionId, session, latest, submission, target.agent, latestRefusal)
      }
      lookups.delete(sessionId)
      await commitProviderSwitchOnRecord(ctx, sessionId, session, latest, {
        provider: target.agent,
        accountHome: existing.accountHome,
        options: filterSupportedSwitchOptions(ctx.deps.agents, target.agent, target.options),
        permissionMode: queuedPickPermissionMode(
          target.agent,
          target.permissionMode,
          latest.permissionMode
        ),
        clientMessageId: submission.clientMessageId
      })
      return 'ready'
    },
    clearSession: (sessionId: string) => void lookups.delete(sessionId),
    dispose: () => {
      disposed = true
      lookups.clear()
    }
  }
}
