// Commit a staged or immediate in-chat harness switch once the outgoing harness owes no work.

import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  attachParamsForRecord,
  resettleOpenStructuredAgentSessionConversation
} from '../host/structured-agent-session-conversation-open'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { adapterSupportsCreateIfDeclared } from '../providers/structured-agent-session-provider-support'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { structuredAgentSessionChildOwesWork } from '../recovery/structured-agent-session-outgrown-child'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import {
  canRestorePreviousProviderHandleChain,
  isProviderHandoffBoundaryIntact
} from '../../../runtime/agent-session/records/agent-session-record-provider-switch'
import { holdProviderSwitchQueuedTurns } from '../delivery/structured-agent-session-queued-pause'
import {
  appendHarnessSwitchDivider,
  buildProviderSwitchHandoff,
  ensureCommittedProviderSwitchDivider,
  hasConversationHistorySinceClear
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
  reconcileLeases?: (sessionId?: string) => Promise<unknown>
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
  const hasHistory = await hasConversationHistorySinceClear(
    session.journal,
    record.lease.runtimeFence
  )
  const previousHandoff = isProviderHandoffBoundaryIntact(record)
    ? record.providerHandoff
    : undefined
  const fromProvider = previousHandoff?.fromProvider ?? record.provider
  const restorePrevious = canRestorePreviousProviderHandleChain(
    record,
    target.provider,
    target.accountHome
  )
  const hadDividerId = previousHandoff?.dividerItemId
  const dividerItemId =
    hasHistory && fromProvider !== target.provider
      ? (hadDividerId ?? `harness-switch:${session.journal.cursor().sequence}`)
      : undefined
  const switchBoundaryOperationId = `switch:${now}:${target.provider}`
  const handoff =
    hasHistory && !restorePrevious
      ? buildProviderSwitchHandoff({
          record,
          previousHandoff,
          fromProvider,
          targetProvider: target.provider,
          dividerItemId,
          switchBoundaryOperationId,
          now
        })
      : undefined
  // Hold pre-switch queued submissions/cards before committing the switch so a failed hold never leaves them runnable on the new provider.
  const heldQueuedTurns = await holdProviderSwitchQueuedTurns(
    session.journal,
    record.lease.runtimeFence
  )
  // Use physicalCursor so imported transcripts match the physical epoch stored on queued cards.
  const switchedAtPosition = session.journal.physicalCursor()
  const updated = await context.deps.store.updateRecord(sessionId, {
    kind: 'commit-provider-switch',
    commit: {
      provider: target.provider,
      accountHome: target.accountHome,
      options: target.options,
      permissionMode: target.permissionMode,
      handoff,
      ...(restorePrevious ? { restorePrevious: true } : { switchBoundaryOperationId }),
      switchedAtPosition,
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
  let publishedJournal = heldQueuedTurns
  if (hasHistory && dividerItemId) {
    await appendHarnessSwitchDivider(session.journal, {
      dividerItemId,
      fromProvider,
      toProvider: target.provider,
      toModel: target.options?.model,
      fence: updated.lease.runtimeFence
    })
    publishedJournal = true
  } else if (hadDividerId && fromProvider === target.provider) {
    await session.journal.appendTombstone(
      { provider: 'orca', clientMessageId: hadDividerId },
      { fence: updated.lease.runtimeFence }
    )
    publishedJournal = true
  }
  if (publishedJournal) {
    context.publish(sessionId, session.journal)
  }
  context.publishWorkChanged(sessionId)
  return updated
}

/** A queued message owns its target until this exact dispatch boundary. */
export async function commitQueuedStructuredAgentSessionTarget(
  context: ProviderSwitchHostContext,
  sessionId: string,
  target: StructuredAgentSessionTargetSelection
): Promise<boolean> {
  const record = context.deps.store.getRecord(sessionId)
  const session = context.sessions.get(sessionId)
  if (!record || !session || target.agent === record.provider) {
    return false
  }
  if (!isAgentSessionProviderSwitchReleased()) {
    context.deps.logger.warn('dropping queued target selection while provider switching is disabled', {
      scope: 'queued-target-selection',
      sessionId,
      agent: target.agent
    })
    return false
  }
  if (!hostSupportsTargetAgent(context.deps, record, target.agent)) {
    throw new Error(`Could not resolve ${target.agent} for this queued message.`)
  }
  if (!context.deps.resolveAgentAccountHome) {
    throw new Error(`Could not resolve an account for ${target.agent}.`)
  }
  let accountHome: AgentSessionAccountHome
  try {
    accountHome = await context.deps.resolveAgentAccountHome(target.agent)
  } catch {
    throw new Error(`Could not resolve an account for ${target.agent}.`)
  }
  if (session.child || (await sessionOwesWorkForProviderSwitch(context, sessionId, session))) {
    return false
  }
  await commitProviderSwitchOnRecord(context, sessionId, session, record, {
    provider: target.agent,
    accountHome,
    ...(target.options ? { options: { ...target.options } } : {}),
    ...(target.permissionMode ? { permissionMode: target.permissionMode } : {})
  })
  return true
}

/** Applies a staged pendingProviderSwitch once the previous harness's turn has finished. */
export async function commitPendingStructuredAgentSessionProviderSwitch(
  context: ProviderSwitchHostContext,
  sessionId: string,
  options?: { reconcile?: boolean }
): Promise<boolean> {
  let record = context.deps.store.getRecord(sessionId)
  const session = context.sessions.get(sessionId)
  if (record && session && (await ensureCommittedProviderSwitchDivider(session.journal, record))) {
    context.publish(sessionId, session.journal)
  }
  if (!record?.pendingProviderSwitch || !session) {
    return false
  }
  // Unreleased, a switch staged by an earlier build is dropped and the chat stays on its agent.
  if (
    !isAgentSessionProviderSwitchReleased() ||
    !hostSupportsTargetAgent(context.deps, record, record.pendingProviderSwitch.provider)
  ) {
    await context.deps.store.updateRecord(sessionId, {
      kind: 'clear-pending-provider-switch',
      now: context.now()
    })
    context.publishWorkChanged(sessionId)
    return false
  }
  // After a crash during a running turn, reconcile the dead live lease and resettle interrupted
  // sends before checking whether work is still owed so the staged switch can commit cleanly.
  if (
    options?.reconcile &&
    !session.child &&
    record.lease.unreconciled &&
    context.reconcileLeases
  ) {
    await context.reconcileLeases(sessionId)
    await resettleOpenStructuredAgentSessionConversation(context.deps, sessionId, session)
    record = context.deps.store.getRecord(sessionId)
    if (!record?.pendingProviderSwitch) {
      return false
    }
  }
  if (await sessionOwesWorkForProviderSwitch(context, sessionId, session)) {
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
    latest.rewind?.phase === 'prepared' ||
    latest.rewind?.phase === 'provider-succeeded' ||
    session.child !== null ||
    latest.lease.ownerProcess !== null ||
    latest.lease.claimStatus !== 'released' ||
    (await sessionOwesWorkForProviderSwitch(context, sessionId, session))
  ) {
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
    'deps' | 'sessions' | 'serialize' | 'stopAgent' | 'startFlights' | 'reconcileLeases'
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
    ...(input.reconcileLeases ? { reconcileLeases: input.reconcileLeases } : {}),
    now: () => input.deps.now?.() ?? Date.now()
  })
  return {
    commitPendingProviderSwitch: (sessionId: string, options?: { reconcile?: boolean }) => {
      const record = input.deps.store.getRecord(sessionId)
      return record?.pendingProviderSwitch || record?.providerHandoff?.dividerItemId
        ? commitPendingStructuredAgentSessionProviderSwitch(getContext(), sessionId, options)
        : Promise.resolve(false)
    },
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
