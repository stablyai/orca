import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionAgentSwitchFailureCause } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { resettleOpenStructuredAgentSessionConversation } from '../host/structured-agent-session-conversation-open'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import {
  commitProviderSwitchOnRecord,
  type createHostProviderSwitchHooks,
  sessionOwesWorkForProviderSwitch,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'
import {
  filterSupportedSwitchOptions,
  queuedPickPermissionMode
} from './structured-agent-session-provider-handoff'
import {
  failSwitch,
  keepOwedSwitchOff,
  refusalFor,
  resolveQueuedStructuredAgentSessionTarget,
  switchLookupFailureCause
} from './structured-agent-session-queued-target-resolve'

type SettledLookup =
  | { state: 'resolved'; accountHome: AgentSessionAccountHome | null }
  | { state: 'failed'; cause?: AgentSessionAgentSwitchFailureCause }

type SwitchLookup = {
  flightKey: string
  clientMessageId: string
  session: StructuredAgentSessionHostSession
} & ({ state: 'pending' } | SettledLookup)

export function createHostSwitchHandoverHooks(
  input: Parameters<typeof createHostProviderSwitchHooks>[0] & {
    wakeDelivery: (sessionId: string) => void
  }
) {
  const lookups = new Map<string, SwitchLookup>()
  const decided = new Map<string, { clientMessageId: string; owed: boolean }>()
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
    flightKey: string,
    owed: boolean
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
      const flight = resolveQueuedStructuredAgentSessionTarget(ctx, sessionId, target, owed)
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
      const released =
        input.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
      const session = released ? input.sessions.get(sessionId) : undefined
      let record = session ? input.deps.store.getRecord(sessionId) : null
      // A pick of another agent wins; else a switch the chat owes rides the first new turn.
      const pick = (current: AgentSessionRecord) =>
        submission.targetSelection?.agent !== current.provider
          ? submission.targetSelection
          : undefined
      // Decided once per message: naming the agent the chat ran is no pick, even once it moved.
      const seen = decided.get(sessionId)
      const owed =
        seen?.clientMessageId === submission.clientMessageId
          ? seen.owed
          : Boolean(record && !pick(record))
      const targetOf = (current: AgentSessionRecord) =>
        owed ? (input.deps.owedSwitch?.target(sessionId, current) ?? undefined) : pick(current)
      let target = record ? targetOf(record) : undefined
      if (!target || !session || !record) {
        return 'ready'
      }
      decided.set(sessionId, { clientMessageId: submission.clientMessageId, owed })
      const ctx = getContext()
      if (!session.child && record.lease.unreconciled && ctx.reconcileLeases) {
        await ctx.reconcileLeases(sessionId)
        await resettleOpenStructuredAgentSessionConversation(ctx.deps, sessionId, session)
        const current = (await session.journal.reads.input({ kind: 'first-queued' })).submission
        if (current?.clientMessageId !== submission.clientMessageId) {
          return 'continue'
        }
        record = ctx.deps.store.getRecord(sessionId)
        target = record ? targetOf(record) : undefined
        if (!record || !target || target.agent === record.provider) {
          return 'ready'
        }
      }
      // An owed switch never holds a message steering into the running turn: it waits for a new one.
      if (await sessionOwesWorkForProviderSwitch(ctx, sessionId, session)) {
        return owed ? 'ready' : 'stop'
      }
      const refuse = (current: AgentSessionRecord, cause?: AgentSessionAgentSwitchFailureCause) =>
        owed
          ? keepOwedSwitchOff(ctx, sessionId, session, current, target!.agent, cause)
          : failSwitch(session, current, submission, target!.agent, cause)
      const initialRefusal = refusalFor(ctx, record, target.agent)
      if (initialRefusal) {
        if (lookups.get(sessionId)?.clientMessageId === submission.clientMessageId) {
          lookups.delete(sessionId)
        }
        return refuse(record, initialRefusal)
      }
      const mode = queuedPickPermissionMode(
        target.agent,
        target.permissionMode,
        record.permissionMode
      )
      const flightKey = `${sessionId}:${target.agent}:${mode ?? ''}:${owed}`
      const existing = lookups.get(sessionId)
      if (
        existing?.session !== session ||
        existing.clientMessageId !== submission.clientMessageId ||
        existing.flightKey !== flightKey
      ) {
        return startLookup(
          ctx,
          sessionId,
          session,
          submission.clientMessageId,
          target,
          flightKey,
          owed
        )
      }
      if (existing.state === 'pending') {
        return 'stop'
      }
      if (existing.state === 'failed' || !existing.accountHome) {
        lookups.delete(sessionId)
        return refuse(record, existing.state === 'failed' ? existing.cause : 'noAccount')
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
      // The bot's agent may have changed again while the chat came to rest; go by the latest.
      if (targetOf(latest)?.agent !== target.agent) {
        lookups.delete(sessionId)
        return 'continue'
      }
      const latestRefusal = refusalFor(ctx, latest, target.agent)
      if (latestRefusal) {
        lookups.delete(sessionId)
        return refuse(latest, latestRefusal)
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
        )
      })
      return 'ready'
    },
    clearSession: (sessionId: string) => {
      lookups.delete(sessionId)
      decided.delete(sessionId)
    },
    dispose: () => {
      disposed = true
      lookups.clear()
      decided.clear()
    }
  }
}
