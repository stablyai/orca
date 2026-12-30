import * as pc from './structured-agent-session-provider-switch-permission-check'
// Commit an in-chat harness switch once the outgoing harness owes no work.

import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import * as bo from '../../../telemetry/bot-outcomes'
import { attachParamsForRecord } from '../acquisition/structured-agent-session-attach'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { adapterSupportsCreateIfDeclared } from '../providers/structured-agent-session-provider-support'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { structuredAgentSessionChildHasOpenWork } from '../termination/structured-agent-session-idle-sweep'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import * as switchRecord from '../../../runtime/agent-session/records/agent-session-record-provider-switch'
import {
  buildProviderSwitchHandoff,
  hasConversationHistorySinceClear,
  resolveSwitchModelDisplayLabel,
  writeOwedProviderSwitchDivider
} from './structured-agent-session-provider-handoff'
import {
  childWorkOpenForProviderSwitch,
  childWorkOwesWakeUpForProviderSwitch,
  wakeUpChildWork
} from './structured-agent-session-provider-switch-owed-work'

export type ProviderSwitchSource = 'explicit' | 'default-follow'

export type ProviderSwitchedHook = ((
  record: AgentSessionRecord,
  previousProvider: StructuredAgentId,
  typedBy?: AgentJournalMessageItem['typedBy'],
  source?: ProviderSwitchSource
) => Promise<void> | void) & {
  isOwnerHomeSwitch?: bo.BotOwnerHomeSwitchCheck<AgentSessionRecord>
  ownerHomeSwitchKey?: (
    ...args: Parameters<bo.BotOwnerHomeSwitchCheck<AgentSessionRecord>>
  ) => string | undefined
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

export const sessionHasOpenDispatch = (
  context: Pick<ProviderSwitchHostContext, 'deps'>,
  sessionId: string
): boolean => {
  const record = context.deps.store.getConversation(sessionId)
  return record !== null && context.deps.hasOpenDispatch?.(record) === true
}

/** Persistent work on the outgoing agent that would park handover past turn end. */
export async function sessionProviderSwitchOwedWorkBlock(
  context: ProviderSwitchHostContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession | undefined,
  options?: { skipChildWork?: boolean; allowOpenWorkerTask?: boolean }
): Promise<ProviderSwitchOwedWorkBlock | null> {
  if (!options?.allowOpenWorkerTask && sessionHasOpenDispatch(context, sessionId)) {
    return 'workerTaskOpen'
  }
  if (options?.skipChildWork || !session) {
    return null
  }
  if (await childWorkOpenForProviderSwitch(context, sessionId, session)) {
    return 'backgroundTasksRunning'
  }
  if (wakeUpChildWork(context, sessionId, session)?.some((work) => work.settledAt !== undefined)) {
    const workHost = { store: context.deps.store, sessions: context.sessions }
    const current = await readHostStructuredAgentSessionWork(workHost, sessionId, {
      kind: 'child-work'
    })
    if (
      (await childWorkOpenForProviderSwitch(context, sessionId, session)) ||
      (await childWorkOwesWakeUpForProviderSwitch(
        context,
        sessionId,
        session,
        current.newestTurnCompletedAt
      ))
    ) {
      return 'backgroundTasksRunning'
    }
  }
  return null
}

export async function sessionOwesWorkForProviderSwitch(
  context: ProviderSwitchHostContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  options?: { allowOpenWorkerTask?: boolean }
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
  const current = await readHostStructuredAgentSessionWork(workHost, sessionId, {
    kind: 'child-work'
  })
  const childWorkBlocks = await childWorkOpenForProviderSwitch(context, sessionId, session)
  const reads = {
    childWorkOpen: () => childWorkBlocks,
    ...(options?.allowOpenWorkerTask
      ? {}
      : { hasOpenDispatch: () => sessionHasOpenDispatch(context, sessionId) }),
    providerHoldsDispatch: () =>
      context.deps.adapter.holdsDispatch?.(sessionId) === true ||
      (session.child?.heldSends?.()?.size ?? 0) > 0
  }
  return (
    structuredAgentSessionChildHasOpenWork(reads, current) ||
    (await childWorkOwesWakeUpForProviderSwitch(
      context,
      sessionId,
      session,
      current.newestTurnCompletedAt
    ))
  )
}

async function switchSender(
  session: StructuredAgentSessionHostSession,
  target: pc.ProviderSwitchCommitTarget,
  onSw?: ProviderSwitchedHook
) {
  if (!onSw || target.typedBy || !target.clientMessageId) {
    return { typedBy: target.typedBy }
  }
  try {
    const sub = await session.journal.reads.itemBody(
      agentJournalSubmissionKey(target.clientMessageId)
    )
    return {
      typedBy: sub?.kind === 'message' ? sub.typedBy : undefined,
      isConnector: sub?.kind === 'message' && sub.origin === 'connector'
    }
  } catch (error: unknown) {
    console.warn('[agent-session] onProviderSwitched failed:', error)
    return { failed: true }
  }
}

async function commitProviderSwitchRecord(
  context: ProviderSwitchHostContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  record: AgentSessionRecord,
  target: pc.ProviderSwitchCommitTarget
): Promise<AgentSessionRecord | null> {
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
  const providerChanged = record.provider !== target.provider
  const sameAgentRecovery =
    !providerChanged && (!previousHandoff || previousHandoff.sameAgentRecovery === true)
  const hasOpenWorkerTask =
    target.hasOpenWorkerTask ??
    (!sameAgentRecovery &&
      !hasHistory &&
      !restorePrevious &&
      Boolean(context.deps.readOpenWorkerTaskHandoff?.({ ...record, provider: target.provider })))
  const handoff =
    (hasHistory || hasOpenWorkerTask) && !restorePrevious
      ? buildProviderSwitchHandoff({
          record,
          previousHandoff,
          fromProvider: previousHandoff?.fromProvider ?? record.provider,
          targetProvider: target.provider,
          switchBoundaryOperationId,
          sameAgentRecovery,
          now
        })
      : undefined
  const fromModel = record.options?.model
  const model = target.options?.model
  const label = (agent: StructuredAgentId, m?: string) => {
    const sid = agent === record.provider ? sessionId : undefined
    return resolveSwitchModelDisplayLabel(context.deps, agent, m, sid, record.launchDirectory)
  }
  const [fromModelLabel, toModelLabel] =
    hasHistory && providerChanged
      ? await Promise.all([label(record.provider, fromModel), label(target.provider, model)])
      : [undefined, undefined]
  // A room follows the assistant's settings at its next message, so that is when it changed.
  const changedBy =
    target.changedBy ??
    (target.source === 'default-follow' && isBotGroupMemberSession(sessionId)
      ? { at: now, via: 'settings' as const }
      : undefined)
  const onSw = providerChanged ? context.deps.onProviderSwitched : undefined
  const { typedBy, isConnector, failed } = await switchSender(session, target, onSw)
  const keepConfirmedHome =
    !!record.confirmedHomeKey &&
    target.source !== 'default-follow' &&
    !failed &&
    record.confirmedHomeKey === onSw?.ownerHomeSwitchKey?.(record, target.provider, typedBy)
  // The record commit is the switch; its divider row is derived from it, here or at next open.
  const updated = await context.deps.store
    .updateRecord(
      sessionId,
      {
        kind: 'commit-provider-switch',
        commit: {
          provider: target.provider,
          accountHome: target.accountHome,
          options: target.options,
          permissionMode: target.permissionMode,
          handoff,
          keepConfirmedHome: !providerChanged || keepConfirmedHome,
          ...(hasHistory && providerChanged
            ? {
                divider: {
                  fromAgent: record.provider,
                  toAgent: target.provider,
                  ...(fromModel ? { fromModel } : {}),
                  ...(model ? { toModel: model } : {}),
                  ...(fromModelLabel ? { fromModelLabel } : {}),
                  ...(toModelLabel ? { toModelLabel } : {}),
                  ...(changedBy ? { changedBy } : {})
                }
              }
            : {}),
          ...(restorePrevious ? { restorePrevious: true } : { switchBoundaryOperationId }),
          now
        }
      },
      pc.providerSwitchPermissionCheck(context.deps, sessionId, record, target)
    )
    .catch(pc.retrySupersededProviderSwitch)
  if (!updated) {
    return null
  }
  if (providerChanged) {
    bo.markBotComposerSwitchCommitted(record)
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
  if (!providerChanged) {
    return updated
  }
  let homeSyncFailed = failed
  if (onSw && !failed) {
    try {
      await onSw(updated, record.provider, typedBy, target.source)
    } catch (error: unknown) {
      homeSyncFailed = true
      console.warn('[agent-session] onProviderSwitched failed:', error)
    }
  }
  const fail = homeSyncFailed ? ('home_sync_failed' as const) : undefined
  bo.reportBotComposerSwitchCommit(onSw, record, target, { tb: typedBy, conn: isConnector, fail })
  return updated
}

export const commitProviderSwitchOnRecord: typeof commitProviderSwitchRecord = (...a) =>
  commitProviderSwitchRecord(...a).catch(bo.onBotComposerSwitchError(a[0].deps, a[3], a[4]))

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
