// Commit an in-chat harness switch once the outgoing harness owes no work.

import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { attachParamsForRecord } from '../host/structured-agent-session-conversation-open'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { adapterSupportsCreateIfDeclared } from '../providers/structured-agent-session-provider-support'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { structuredAgentSessionChildOwesWork } from '../recovery/structured-agent-session-outgrown-child'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import * as switchRecord from '../../../runtime/agent-session/records/agent-session-record-provider-switch'
import {
  appendHarnessSwitchDivider,
  buildProviderSwitchHandoff,
  hasConversationHistorySinceClear,
  hasProviderHandoffBeenConsumed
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
  publishSwitchDividers?: (
    sessionId: string,
    journal: StructuredAgentSessionHostSession['journal'],
    retractedItemId?: string
  ) => void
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
    submissionSequence?: number
    submissionId?: string
  }
): Promise<AgentSessionRecord> {
  const now = context.now()
  const hasHistory = await hasConversationHistorySinceClear(
    session.journal,
    record.lease.runtimeFence
  )
  const handoffConsumed =
    record.providerHandoff !== undefined &&
    record.providerSwitchedAtFence !== undefined &&
    (await hasProviderHandoffBeenConsumed(
      session.journal,
      record.providerSwitchedAtFence,
      target.submissionId ?? '',
      record.lease.runtimeFence
    ))
  // If a prior accepted switch crashed before clearing handoff, materialize its permanent divider first.
  if (handoffConsumed && record.providerHandoff?.dividerItemId) {
    await materializeHandoffDivider(
      session.journal,
      record.providerHandoff,
      record.lease.runtimeFence,
      () => context.publish(sessionId, session.journal)
    )
  }
  const previousHandoff =
    !handoffConsumed && switchRecord.isProviderHandoffBoundaryIntact(record)
      ? record.providerHandoff
      : undefined
  const fromProvider = previousHandoff?.fromProvider ?? record.provider
  const restorePrevious =
    !handoffConsumed &&
    switchRecord.canRestorePreviousProviderHandleChain(record, target.provider, target.accountHome)
  const hadDividerId = previousHandoff?.dividerItemId
  const cursor = session.journal.cursor()
  const anchorSequence = Math.max(0, (target.submissionSequence ?? cursor.sequence) - 1)
  const dividerItemId =
    hasHistory && !restorePrevious && fromProvider !== target.provider
      ? (hadDividerId ?? `harness-switch:${anchorSequence}`)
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
          ...(target.options?.model ? { dividerToModel: target.options.model } : {}),
          dividerEpoch: cursor.epoch,
          dividerAnchorSequence: anchorSequence,
          switchBoundaryOperationId,
          now
        })
      : undefined
  const retractedItemId =
    (restorePrevious || fromProvider === target.provider) && hadDividerId
      ? agentJournalItemKey({ provider: 'orca', clientMessageId: hadDividerId })
      : undefined
  // Record is the sole source of truth for an unaccepted switch (one atomic store write, zero tombstones).
  const updated = await context.deps.store.updateRecord(sessionId, {
    kind: 'commit-provider-switch',
    commit: {
      provider: target.provider,
      accountHome: target.accountHome,
      options: target.options,
      permissionMode: target.permissionMode,
      handoff,
      ...(restorePrevious ? { restorePrevious: true } : { switchBoundaryOperationId }),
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
  if (dividerItemId || retractedItemId) {
    context.publishSwitchDividers?.(sessionId, session.journal, retractedItemId)
  }
  context.publishWorkChanged(sessionId)
  return updated
}

export function createHostProviderSwitchHooks(
  input: Pick<
    ProviderSwitchHostContext,
    'deps' | 'sessions' | 'serialize' | 'stopAgent' | 'startFlights' | 'reconcileLeases'
  > & {
    openConversation: ProviderSwitchHostContext['openConversation']
    clientDelivery: {
      subscribers: {
        publish: ProviderSwitchHostContext['publish']
        publishSwitchDividers?: ProviderSwitchHostContext['publishSwitchDividers']
      }
      publishGenerationEnded: ProviderSwitchHostContext['publishWorkChanged']
      readChildWork: ProviderSwitchHostContext['readChildWork']
      childWorkOpen: ProviderSwitchHostContext['childWorkOpen']
      readStopping: ProviderSwitchHostContext['readStopping']
    }
  }
) {
  return {
    clearProviderHandoff,
    reconcileOpenedHandoff: async (
      sessionId: string,
      journal: StructuredAgentSessionHostSession['journal']
    ): Promise<void> => {
      const record = input.deps.store.getRecord(sessionId)
      if (
        record?.providerHandoff &&
        record.providerSwitchedAtFence !== undefined &&
        (await hasProviderHandoffBeenConsumed(
          journal,
          record.providerSwitchedAtFence,
          '',
          record.lease.runtimeFence
        ))
      ) {
        await clearProviderHandoff(sessionId)
      }
    }
  }
  async function clearProviderHandoff(sessionId: string): Promise<void> {
    const record = input.deps.store.getRecord(sessionId)
    const handoff = record?.providerHandoff
    if (!record || !handoff) {
      return
    }
    if (handoff.dividerItemId) {
      const session = input.sessions.get(sessionId)
      if (session) {
        await materializeHandoffDivider(session.journal, handoff, record.lease.runtimeFence, () =>
          input.clientDelivery.subscribers.publish(sessionId, session.journal)
        )
      }
    }
    await input.deps.store.updateRecord(sessionId, {
      kind: 'clear-provider-handoff',
      now: input.deps.now?.() ?? Date.now()
    })
  }
}

export async function materializeHandoffDivider(
  journal: StructuredAgentSessionHostSession['journal'],
  handoff: NonNullable<AgentSessionRecord['providerHandoff']>,
  fence: number,
  publish: () => void
): Promise<void> {
  if (!handoff.dividerItemId) {
    return
  }
  if (
    await appendHarnessSwitchDivider(journal, {
      dividerItemId: handoff.dividerItemId,
      fromProvider: handoff.fromProvider,
      toProvider: handoff.toProvider,
      toModel: handoff.dividerToModel,
      anchorSequence: handoff.dividerAnchorSequence,
      fence
    })
  ) {
    publish()
  }
}
