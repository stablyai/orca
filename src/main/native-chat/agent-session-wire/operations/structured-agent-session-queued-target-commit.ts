import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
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
  queuedPickApprovalRefusal,
  queuedPickPermissionMode
} from './structured-agent-session-provider-handoff'
import {
  announceSwitchMessageAdmitted,
  consumeDeferredMessageAdmitted
} from './structured-agent-session-message-admitted'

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
    throw new Error(`Could not resolve ${target.agent} for this queued message.`)
  }
  const resolveHome = context.deps.resolveSwitchAccountHome
  if (!resolveHome) {
    throw new Error(`Could not resolve an account for ${target.agent}.`)
  }
  try {
    const mode = queuedPickPermissionMode(
      target.agent,
      target.permissionMode,
      record.permissionMode
    )
    return await resolveHome(target.agent, record, mode)
  } catch {
    throw new Error(`Could not resolve an account for ${target.agent}.`)
  }
}

/** Dead compat stubs removed with the staging paths in follow-up PR 3. */
export const stageResolvedStructuredAgentSessionTarget = async (..._args: unknown[]) => false
export const stageQueuedStructuredAgentSessionTarget = async (..._args: unknown[]) => false

async function failSwitch(
  session: StructuredAgentSessionHostSession,
  fence: number,
  submission: AgentJournalSubmission,
  reason: string
): Promise<'continue'> {
  consumeDeferredMessageAdmitted(session.journal, submission.clientMessageId)
  const detail = providerDiagnostic(reason, 'person')
  const words = agentSessionFailureWords(
    agentSessionFailureFact('providerRejected', {
      ...(detail ? { detail } : {}),
      neverReachedAgent: true
    }),
    { surface: 'rejection' }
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
  | { state: 'failed'; reason: string }

type SwitchLookup = {
  flightKey: string
  clientMessageId: string
  session: StructuredAgentSessionHostSession
} & ({ state: 'pending' } | SettledLookup)

function refusalFor(
  ctx: ProviderSwitchHostContext,
  record: AgentSessionRecord,
  agent: StructuredAgentId
) {
  return (
    queuedPickApprovalRefusal(agent, record) ??
    (hostSupportsTargetAgent(ctx.deps, record, agent)
      ? undefined
      : `Could not resolve ${agent} for this queued message.`)
  )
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
  const getContext = (): ProviderSwitchHostContext => {
    const { subscribers, publishGenerationEnded, readChildWork, childWorkOpen, readStopping } =
      input.clientDelivery
    return {
      ...input,
      readChildWork,
      childWorkOpen,
      readStopping,
      publish: (id, journal) => subscribers.publish(id, journal),
      publishWorkChanged: (id) => publishGenerationEnded(id),
      now: () => input.deps.now?.() ?? Date.now()
    }
  }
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
          (err: unknown) =>
            settle({ state: 'failed', reason: err instanceof Error ? err.message : String(err) })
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
      const session = target ? input.sessions.get(sessionId) : undefined
      let record = session ? input.deps.store.getRecord(sessionId) : null
      const id = submission.clientMessageId
      const ready = async (rec: AgentSessionRecord, onlyDeferred = true): Promise<'ready'> => {
        await announceSwitchMessageAdmitted(input.deps, session!, rec, id, onlyDeferred)
        return 'ready'
      }
      if (!target || !session || !record || !released || target.agent === record.provider) {
        return session && record ? ready(record) : 'ready'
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
          return record ? ready(record) : 'ready'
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
        return failSwitch(session, record.lease.runtimeFence, submission, initialRefusal)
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
        const msg =
          existing.state === 'failed'
            ? existing.reason
            : `Could not resolve an account for ${target.agent}.`
        return failSwitch(session, record.lease.runtimeFence, submission, msg)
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
        return ready(latest)
      }
      const latestRefusal = refusalFor(ctx, latest, target.agent)
      if (latestRefusal) {
        lookups.delete(sessionId)
        return failSwitch(session, latest.lease.runtimeFence, submission, latestRefusal)
      }
      lookups.delete(sessionId)
      const updated = await commitProviderSwitchOnRecord(ctx, sessionId, session, latest, {
        provider: target.agent,
        accountHome: existing.accountHome,
        options: filterSupportedSwitchOptions(ctx.deps.agents, target.agent, target.options),
        permissionMode: queuedPickPermissionMode(
          target.agent,
          target.permissionMode,
          latest.permissionMode
        )
      })
      return ready(updated, false)
    },
    clearSession: (sessionId: string) => {
      lookups.delete(sessionId)
    },
    dispose: () => {
      disposed = true
      lookups.clear()
    }
  }
}
