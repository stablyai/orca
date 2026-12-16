import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
// Commit an in-chat harness switch once the outgoing harness owes no work.

import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionLeaseOwnerVerdict } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentChildWorkView } from '../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { attachParamsForRecord } from '../host/structured-agent-session-conversation-open'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { adapterSupportsCreateIfDeclared } from '../providers/structured-agent-session-provider-support'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import {
  structuredAgentSessionChildOwesWakeUp,
  structuredAgentSessionChildOwesWork
} from '../recovery/structured-agent-session-outgrown-child'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import * as switchRecord from '../../../runtime/agent-session/records/agent-session-record-provider-switch'
import {
  buildProviderSwitchHandoff,
  hasConversationHistorySinceClear,
  writeOwedProviderSwitchDivider
} from './structured-agent-session-provider-handoff'

export type ProviderSwitchSource = 'explicit' | 'default-follow'

export type ProviderSwitchHooks = {
  /** A chat's provider switched on disk; failures are caught and logged so switching never breaks. */
  onProviderSwitched?: (
    record: AgentSessionRecord,
    previousProvider: StructuredAgentId,
    typedBy?: AgentJournalMessageItem['typedBy'],
    source?: ProviderSwitchSource
  ) => Promise<void> | void
  /** Derives an effective target pick for targetless independent turns (e.g. owner bot Home following a saved default change). */
  resolveDefaultTargetSelection?: (
    record: AgentSessionRecord
  ) => StructuredAgentSessionTargetSelection | undefined
  commitDefaultProviderSwitch?: <T>(sessionId: string, write: () => Promise<T>) => Promise<T | null>
}

export type ProviderSwitchHostContext = Pick<
  StructuredAgentSessionMutationContext,
  | 'deps'
  | 'sessions'
  | 'serialize'
  | 'openConversation'
  | 'publish'
  | 'clearPromptSuggestion'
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

export type ProviderSwitchOwedWorkBlock = 'workerTaskOpen' | 'backgroundTasksRunning'

/** An exited agent cannot run the wake-up turn its settled child work waits for. */
function wakeUpChildWork(
  context: ProviderSwitchHostContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession
): AgentChildWorkView[] | undefined {
  const record = session.child === null ? context.deps.store.getRecord(sessionId) : null
  return record && agentSessionLeaseOwnerVerdict(record.lease) === 'exited'
    ? undefined
    : context.readChildWork(sessionId)
}

/** Persistent work on the outgoing agent that would park handover past turn end. */
export async function sessionProviderSwitchOwedWorkBlock(
  context: ProviderSwitchHostContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession | undefined,
  options?: { skipChildWork?: boolean }
): Promise<ProviderSwitchOwedWorkBlock | null> {
  const record = context.deps.store.getConversation(sessionId)
  if (record !== null && context.deps.hasOpenDispatch?.(record) === true) {
    return 'workerTaskOpen'
  }
  if (options?.skipChildWork || !session) {
    return null
  }
  if (context.childWorkOpen(sessionId)) {
    return 'backgroundTasksRunning'
  }
  if (wakeUpChildWork(context, sessionId, session)?.some((work) => work.settledAt !== undefined)) {
    const workHost = { store: context.deps.store, sessions: context.sessions }
    const current = await readHostStructuredAgentSessionWork(workHost, sessionId, {
      kind: 'child-work'
    })
    if (
      context.childWorkOpen(sessionId) ||
      structuredAgentSessionChildOwesWakeUp(
        current.newestTurnCompletedAt,
        wakeUpChildWork(context, sessionId, session)
      )
    ) {
      return 'backgroundTasksRunning'
    }
  }
  return null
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
    childWork: () => wakeUpChildWork(context, sessionId, session),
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
    clientMessageId?: string
    typedBy?: AgentJournalMessageItem['typedBy']
    source?: ProviderSwitchSource
    defaultStillCurrent?: () => boolean
  }
): Promise<AgentSessionRecord | 'reselect' | null> {
  // An earlier switch's divider lands first, so a new switch never replaces one still owed.
  await writeOwedProviderSwitchDivider(session.journal, record)
  const now = context.now()
  const hasHistory = await hasConversationHistorySinceClear(
    session.journal,
    record.lease.runtimeFence
  )
  const previousHandoff = switchRecord.isProviderHandoffBoundaryIntact(record)
    ? record.providerHandoff
    : undefined
  const restorePrevious = switchRecord.canRestorePreviousProviderHandleChain(
    record,
    target.provider,
    target.accountHome
  )
  const switchBoundaryOperationId = `switch:${now}:${target.provider}`
  const handoff =
    hasHistory && !restorePrevious
      ? buildProviderSwitchHandoff({
          record,
          previousHandoff,
          fromProvider: previousHandoff?.fromProvider ?? record.provider,
          targetProvider: target.provider,
          switchBoundaryOperationId,
          now
        })
      : undefined
  const model = target.options?.model
  // The record commit is the switch; its divider row is derived from it, here or at next open.
  const write = () =>
    context.deps.store.updateRecord(sessionId, {
      kind: 'commit-provider-switch',
      commit: {
        provider: target.provider,
        accountHome: target.accountHome,
        options: target.options,
        permissionMode: target.permissionMode,
        handoff,
        ...(hasHistory
          ? {
              divider: {
                fromAgent: record.provider,
                toAgent: target.provider,
                ...(model ? { toModel: model } : {})
              }
            }
          : {}),
        ...(restorePrevious ? { restorePrevious: true } : { switchBoundaryOperationId }),
        now
      }
    })
  // Both the history read and another member's write can outlast a change in settings.
  const commit = (): Promise<AgentSessionRecord | 'reselect'> =>
    target.defaultStillCurrent && !target.defaultStillCurrent()
      ? Promise.resolve('reselect')
      : write()
  const updated =
    target.source === 'default-follow' && context.deps.commitDefaultProviderSwitch
      ? await context.deps.commitDefaultProviderSwitch(sessionId, commit)
      : await commit()
  if (!updated || updated === 'reselect') {
    return updated
  }
  const providerChanged = record.provider !== target.provider
  if (providerChanged) {
    context.clearPromptSuggestion?.(sessionId)
  }
  const conversation = context.deps.store.getConversation(sessionId)
  if (conversation) {
    session.params = attachParamsForRecord(conversation, {
      clientOperationId: session.params.envelope.clientOperationId,
      expectedRuntimeFence: updated.lease.runtimeFence
    })
  }
  let journalChanged = await writeOwedProviderSwitchDivider(session.journal, updated)
  if (providerChanged) {
    const pauses = await session.journal.queuedMessages.pauses()
    if (
      pauses.length > 0 &&
      pauses.every((pause) => pause.reason === 'failed' && pause.usageLimit)
    ) {
      await session.journal.write({ kind: 'queue-resume', fence: updated.lease.runtimeFence })
      journalChanged = true
    }
  }
  if (journalChanged) {
    context.publish(sessionId, session.journal)
  }
  context.publishWorkChanged(sessionId)
  if (context.deps.onProviderSwitched) {
    try {
      const submitted =
        target.typedBy === undefined && target.clientMessageId
          ? await session.journal.reads.itemBody(agentJournalSubmissionKey(target.clientMessageId))
          : undefined
      const typedBy =
        target.typedBy ?? (submitted?.kind === 'message' ? submitted.typedBy : undefined)
      await context.deps.onProviderSwitched(updated, record.provider, typedBy, target.source)
    } catch (error: unknown) {
      console.warn('[agent-session] onProviderSwitched failed:', error)
    }
  }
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
        promptSuggestions: { publish: (sessionId: string, suggestion: null) => void }
      }
      publishGenerationEnded: ProviderSwitchHostContext['publishWorkChanged']
      readChildWork: ProviderSwitchHostContext['readChildWork']
      childWorkOpen: ProviderSwitchHostContext['childWorkOpen']
      readStopping: ProviderSwitchHostContext['readStopping']
    }
  }
) {
  return {
    clearProviderHandoff: async (sessionId: string): Promise<void> => {
      if (!input.deps.store.getRecord(sessionId)?.providerHandoff) {
        return
      }
      await input.deps.store.updateRecord(sessionId, {
        kind: 'clear-provider-handoff',
        now: input.deps.now?.() ?? Date.now()
      })
    }
  }
}
