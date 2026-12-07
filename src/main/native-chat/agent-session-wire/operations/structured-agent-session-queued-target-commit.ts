import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { isAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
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

/** Resolves a pick's account when its message is sent, so dispatch never waits on a lookup. A pick
 *  that names no resolvable account keeps none, and is refused if it ever has to switch. */
export async function withPickAccountHome(
  deps: Pick<
    StructuredAgentSessionHostDeps,
    'store' | 'agents' | 'adapter' | 'resolveSwitchAccountHome' | 'isProviderSwitchReleased'
  >,
  sessionId: string,
  target: StructuredAgentSessionTargetSelection | undefined
): Promise<StructuredAgentSessionTargetSelection | undefined> {
  if (!target) {
    return undefined
  }
  const { accountHome: _callerHome, ...pick } = target
  const record = deps.store.getRecord(sessionId)
  const released = deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
  if (!released || !record) {
    return pick
  }
  // A pick of the chat's own agent keeps the account it runs on, with no lookup.
  if (pick.agent === record.provider) {
    return { ...pick, accountHome: record.accountHome }
  }
  if (!deps.resolveSwitchAccountHome) {
    return pick
  }
  if (!hostSupportsTargetAgent(deps, record, pick.agent)) {
    return pick
  }
  const mode = queuedPickPermissionMode(pick.agent, pick.permissionMode, record.permissionMode)
  try {
    return { ...pick, accountHome: await deps.resolveSwitchAccountHome(pick.agent, record, mode) }
  } catch {
    return pick
  }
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
      const accountHome = isAgentSessionAccountHome(target.accountHome)
        ? target.accountHome
        : undefined
      const refusal = refusalFor(ctx, record, target.agent)
      if (refusal || !accountHome) {
        const reason = refusal ?? `Could not resolve an account for ${target.agent}.`
        return failSwitch(session, record.lease.runtimeFence, submission, reason)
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
        )
      })
      return 'ready'
    }
  }
}
