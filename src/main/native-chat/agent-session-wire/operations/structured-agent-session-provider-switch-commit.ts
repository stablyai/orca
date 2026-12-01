// Commit a staged or immediate in-chat harness switch once the outgoing harness owes no work.

import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
  type AgentSessionProviderHandoff
} from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { attachParamsForRecord } from '../host/structured-agent-session-conversation-open'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { adapterSupportsCreateIfDeclared } from '../providers/structured-agent-session-provider-support'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { structuredAgentSessionChildOwesWork } from '../recovery/structured-agent-session-outgrown-child'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import {
  hasConversationHistorySinceClear,
  providerDisplayName
} from './structured-agent-session-provider-handoff'

export type ProviderSwitchHostContext = Pick<
  StructuredAgentSessionMutationContext,
  | 'deps'
  | 'sessions'
  | 'serialize'
  | 'openConversation'
  | 'publish'
  | 'publishWorkChanged'
  | 'readChildWork'
  | 'childWorkOpen'
  | 'readStopping'
  | 'stopAgent'
  | 'now'
> & {
  startFlights?: StructuredAgentSessionMutationContext['startFlights']
}

export function hostSupportsTargetAgent(
  deps: Pick<StructuredAgentSessionHostDeps, 'agents' | 'adapter'>,
  record: AgentSessionRecord,
  agent: StructuredAgentId
): boolean {
  return (
    deps.agents.definition(agent) !== null &&
    adapterSupportsCreateIfDeclared(deps.adapter, record.location, agent)
  )
}

export async function sessionOwesWorkForProviderSwitch(
  context: ProviderSwitchHostContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession
): Promise<boolean> {
  if (
    context.startFlights?.get(sessionId) ||
    (await context.readStopping(sessionId)) ||
    session.child?.phase === 'starting' ||
    session.child?.close
  ) {
    return true
  }
  const workHost = { store: context.deps.store, sessions: context.sessions }
  const { state } = await readHostStructuredAgentSessionWork(workHost, sessionId, { kind: 'state' })
  if (
    state.activeTurn !== null ||
    state.owedEnteredSubmissions.length > 0 ||
    state.commandAdmission.promptPending
  ) {
    return true
  }
  return structuredAgentSessionChildOwesWork({
    currentWork: () =>
      readHostStructuredAgentSessionWork(workHost, sessionId, { kind: 'child-work' }),
    childWork: () => context.readChildWork(sessionId),
    childWorkOpen: () => context.childWorkOpen(sessionId),
    hasOpenDispatch: () => {
      const record = context.deps.store.getConversation(sessionId)
      return record !== null && context.deps.hasOpenDispatch?.(record) === true
    },
    providerHoldsDispatch: () =>
      context.deps.adapter.holdsDispatch?.(sessionId) === true ||
      (session.child?.heldSends?.()?.size ?? 0) > 0
  })
}

export async function commitProviderSwitchOnRecord(
  context: ProviderSwitchHostContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  record: AgentSessionRecord,
  target: {
    provider: StructuredAgentId
    accountHome: AgentSessionAccountHome
    options?: Record<string, string>
    permissionMode?: string
  }
): Promise<AgentSessionRecord> {
  const now = context.now()
  const hasHistory = await hasConversationHistorySinceClear(session.journal)
  const fromProvider = record.providerHandoff?.fromProvider ?? record.provider
  const hadDividerId = record.providerHandoff?.dividerItemId
  const dividerItemId =
    hasHistory && fromProvider !== target.provider
      ? (hadDividerId ?? `harness-switch:${session.journal.cursor().sequence}`)
      : undefined
  const handoff: AgentSessionProviderHandoff | undefined = hasHistory
    ? {
        fromProvider,
        toProvider: target.provider,
        switchedAt: now,
        ...(dividerItemId ? { dividerItemId } : {}),
        contextRequired: true
      }
    : undefined
  const updated = await context.deps.store.updateRecord(sessionId, {
    kind: 'commit-provider-switch',
    commit: {
      provider: target.provider,
      accountHome: target.accountHome,
      options: target.options,
      permissionMode: target.permissionMode,
      handoff,
      now
    }
  })
  const conversation = context.deps.store.getConversation(sessionId)
  if (conversation) {
    session.params = attachParamsForRecord(conversation, {
      clientOperationId: session.params.envelope.clientOperationId,
      expectedRuntimeFence: updated.lease.runtimeFence
    })
  }
  if (hasHistory && dividerItemId) {
    await session.journal.appendItem(
      { provider: 'orca', clientMessageId: dividerItemId },
      {
        kind: 'status',
        presentation: AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
        text: `Switched from ${providerDisplayName(fromProvider)} to ${providerDisplayName(target.provider)}`,
        harnessSwitch: {
          fromAgent: fromProvider,
          toAgent: target.provider,
          ...(target.options?.model ? { toModel: target.options.model } : {})
        }
      },
      { fence: updated.lease.runtimeFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    context.publish(sessionId, session.journal)
  } else if (hadDividerId && fromProvider === target.provider) {
    await session.journal.appendTombstone(
      { provider: 'orca', clientMessageId: hadDividerId },
      { fence: updated.lease.runtimeFence }
    )
    context.publish(sessionId, session.journal)
  }
  context.publishWorkChanged(sessionId)
  return updated
}

/** Applies a staged pendingProviderSwitch once the previous harness's turn has finished. */
export async function commitPendingStructuredAgentSessionProviderSwitch(
  context: ProviderSwitchHostContext,
  sessionId: string
): Promise<boolean> {
  const record = context.deps.store.getRecord(sessionId)
  const session = context.sessions.get(sessionId)
  if (
    !record?.pendingProviderSwitch ||
    !session ||
    (await sessionOwesWorkForProviderSwitch(context, sessionId, session))
  ) {
    return false
  }
  if (session.child) {
    await context.stopAgent(sessionId, { cause: 'evict', resting: true })
  }
  const latest = context.deps.store.getRecord(sessionId)
  const pending = latest?.pendingProviderSwitch
  if (
    !latest ||
    !pending ||
    session.child !== null ||
    latest.lease.ownerProcess !== null ||
    latest.lease.claimStatus !== 'released' ||
    (await sessionOwesWorkForProviderSwitch(context, sessionId, session))
  ) {
    return false
  }
  if (!hostSupportsTargetAgent(context.deps, latest, pending.provider)) {
    await context.deps.store.updateRecord(sessionId, {
      kind: 'clear-pending-provider-switch',
      now: context.now()
    })
    context.publishWorkChanged(sessionId)
    return false
  }
  await commitProviderSwitchOnRecord(context, sessionId, session, latest, {
    provider: pending.provider,
    accountHome: pending.accountHome,
    options: pending.options,
    permissionMode: pending.permissionMode
  })
  return true
}

export function createHostProviderSwitchHooks(
  input: Pick<
    ProviderSwitchHostContext,
    'deps' | 'sessions' | 'serialize' | 'stopAgent' | 'startFlights'
  > & {
    openConversation: ProviderSwitchHostContext['openConversation']
    clientDelivery: {
      subscribers: { publish: ProviderSwitchHostContext['publish'] }
      publishGenerationEnded: ProviderSwitchHostContext['publishWorkChanged']
      readChildWork: ProviderSwitchHostContext['readChildWork']
      childWorkOpen: ProviderSwitchHostContext['childWorkOpen']
      readStopping: ProviderSwitchHostContext['readStopping']
    }
  }
) {
  const getContext = (): ProviderSwitchHostContext => ({
    deps: input.deps,
    sessions: input.sessions,
    serialize: input.serialize,
    openConversation: input.openConversation,
    publish: (id, journal) => input.clientDelivery.subscribers.publish(id, journal),
    publishWorkChanged: (id) => input.clientDelivery.publishGenerationEnded(id),
    readChildWork: input.clientDelivery.readChildWork,
    childWorkOpen: input.clientDelivery.childWorkOpen,
    readStopping: input.clientDelivery.readStopping,
    stopAgent: input.stopAgent,
    ...(input.startFlights ? { startFlights: input.startFlights } : {}),
    now: () => input.deps.now?.() ?? Date.now()
  })
  return {
    commitPendingProviderSwitch: (sessionId: string) =>
      input.deps.store.getRecord(sessionId)?.pendingProviderSwitch
        ? commitPendingStructuredAgentSessionProviderSwitch(getContext(), sessionId)
        : Promise.resolve(false),
    clearProviderHandoff: async (sessionId: string): Promise<void> => {
      const ctx = getContext()
      if (!ctx.deps.store.getRecord(sessionId)?.providerHandoff) {
        return
      }
      await ctx.deps.store.updateRecord(sessionId, {
        kind: 'clear-provider-handoff',
        now: ctx.now()
      })
    }
  }
}
