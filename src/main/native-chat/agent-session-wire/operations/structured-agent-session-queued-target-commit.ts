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
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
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

/** Resolve the target agent's account home at enqueue (off the session lane) so dispatch needs no lookup. */
export async function resolveTargetAccountHomeForEnqueue(
  deps: Pick<
    StructuredAgentSessionHostDeps,
    'store' | 'agents' | 'adapter' | 'resolveSwitchAccountHome' | 'isProviderSwitchReleased'
  >,
  input: {
    envelope: { sessionId: string }
    targetSelection?: StructuredAgentSessionTargetSelection
  }
): Promise<AgentSessionAccountHome | undefined> {
  const {
    envelope: { sessionId },
    targetSelection: target
  } = input
  if (!target || !(deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased())) {
    return undefined
  }
  if (target.accountHome) {
    return target.accountHome
  }
  const record = deps.store.getRecord(sessionId)
  if (!record) {
    return undefined
  }
  if (target.agent === record.provider) {
    return record.accountHome
  }
  if (
    queuedPickApprovalRefusal(target.agent, record) ||
    !hostSupportsTargetAgent(deps, record, target.agent)
  ) {
    return undefined
  }
  const resolveHome = deps.resolveSwitchAccountHome
  if (!resolveHome) {
    return undefined
  }
  try {
    const mode = queuedPickPermissionMode(
      target.agent,
      target.permissionMode,
      record.permissionMode
    )
    return await resolveHome(target.agent, record, mode)
  } catch {
    return undefined
  }
}

/** Only resolves off-lane when retrying a card whose earlier enqueue could not resolve an account. */
export async function resolveQueuedCardAccountHomeForRetry(
  context: Pick<ProviderSwitchHostContext, 'deps' | 'sessions'>,
  params: { envelope: { sessionId: string }; messageId: string }
): Promise<AgentSessionAccountHome | undefined> {
  const { sessionId } = params.envelope
  const row = await Promise.resolve(
    context.sessions.get(sessionId)?.journal.queuedMessages.get(params.messageId)
  )
  return row?.targetSelection && !row.targetSelection.accountHome
    ? resolveTargetAccountHomeForEnqueue(context.deps, {
        envelope: { sessionId },
        targetSelection: row.targetSelection
      })
    : undefined
}

export function queuedSubmissionTargetField(
  deps: Pick<StructuredAgentSessionHostDeps, 'isProviderSwitchReleased'>,
  record: AgentSessionRecord | null,
  row: { targetSelection?: StructuredAgentSessionTargetSelection },
  retriedAccountHome: AgentSessionAccountHome | undefined
): { targetSelection: StructuredAgentSessionTargetSelection } | undefined {
  const target = row.targetSelection
  if (!target || !(deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased())) {
    return undefined
  }
  const accountHome =
    target.accountHome ??
    (record && target.agent === record.provider ? record.accountHome : retriedAccountHome)
  return { targetSelection: accountHome ? { ...target, accountHome } : target }
}

async function failSwitch(
  session: StructuredAgentSessionHostSession,
  fence: number,
  submission: AgentJournalSubmission,
  reason: string
): Promise<'continue'> {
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
  input: Parameters<typeof createHostProviderSwitchHooks>[0]
) {
  const getContext = (): ProviderSwitchHostContext => {
    const { subscribers, publishGenerationEnded, readChildWork, childWorkOpen, readStopping } =
      input.clientDelivery
    return {
      ...input,
      readChildWork,
      childWorkOpen,
      readStopping,
      publish: (id, journal) => subscribers.publish(id, journal),
      publishSwitchDividers: (id, journal) => subscribers.publishSwitchDividers?.(id, journal),
      publishWorkChanged: (id) => publishGenerationEnded(id),
      now: () => input.deps.now?.() ?? Date.now()
    }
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
        return failSwitch(session, record.lease.runtimeFence, submission, initialRefusal)
      }
      const accountHome = target.accountHome
      if (!accountHome) {
        return failSwitch(
          session,
          record.lease.runtimeFence,
          submission,
          `Could not resolve an account for ${target.agent}.`
        )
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
        return 'ready'
      }
      const latestRefusal = refusalFor(ctx, latest, target.agent)
      if (latestRefusal) {
        return failSwitch(session, latest.lease.runtimeFence, submission, latestRefusal)
      }
      await commitProviderSwitchOnRecord(ctx, sessionId, session, latest, {
        provider: target.agent,
        accountHome,
        options: filterSupportedSwitchOptions(ctx.deps.agents, target.agent, target.options),
        permissionMode: queuedPickPermissionMode(
          target.agent,
          target.permissionMode,
          latest.permissionMode
        ),
        submissionSequence: submission.submittedSequence,
        submissionId: submission.clientMessageId
      })
      return 'ready'
    }
  }
}
