// Switch a chat's harness in place: immediately when idle, or staged while a turn runs so the
// active turn finishes undisturbed and the next/queued turn starts on the new harness with context.

import type {
  AgentSessionPendingProviderSwitch,
  AgentSessionSwitchProviderResult
} from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import {
  isAgentSessionRefusalError,
  refuse
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import { openForWrite } from './structured-agent-session-send-preparation'
import {
  filterSupportedSwitchOptions,
  resolveCompatiblePermissionMode
} from './structured-agent-session-provider-handoff'
import {
  commitProviderSwitchOnRecord,
  hostSupportsTargetAgent,
  sessionOwesWorkForProviderSwitch
} from './structured-agent-session-provider-switch-commit'

export {
  commitPendingStructuredAgentSessionProviderSwitch,
  createHostProviderSwitchHooks,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'
export { commitQueuedStructuredAgentSessionTarget } from './structured-agent-session-queued-target-commit'

export type SwitchStructuredAgentSessionProviderParams = {
  envelope: AgentSessionMutationEnvelope
  agent: StructuredAgentId
  accountHome: AgentSessionAccountHome | (() => Promise<AgentSessionAccountHome>)
  options?: Readonly<Record<string, string>>
  permissionMode?: string
}

function isReplayedSwitchResult(value: unknown): value is AgentSessionSwitchProviderResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'agent' in value &&
    typeof value.agent === 'string' &&
    'applied' in value &&
    (value.applied === 'immediate' ||
      value.applied === 'pending' ||
      value.applied === 'unchanged') &&
    'options' in value &&
    typeof value.options === 'object' &&
    value.options !== null
  )
}

function readReplayedSwitchResult(
  value: unknown,
  fallbackAgent: StructuredAgentId
): AgentSessionSwitchProviderResult {
  return isReplayedSwitchResult(value)
    ? value
    : { agent: fallbackAgent, applied: 'unchanged', options: {} }
}

function switchProviderFields(params: SwitchStructuredAgentSessionProviderParams) {
  return {
    agent: params.agent,
    ...(params.options && Object.keys(params.options).length > 0
      ? { options: params.options }
      : {}),
    ...(params.permissionMode ? { permissionMode: params.permissionMode } : {})
  }
}

export async function switchStructuredAgentSessionProvider(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: SwitchStructuredAgentSessionProviderParams
): Promise<AgentSessionMutationResult<AgentSessionSwitchProviderResult>> {
  const { sessionId } = params.envelope
  return mutateStructuredAgentSession<AgentSessionSwitchProviderResult>(
    context,
    caller,
    params.envelope,
    {
      method: 'agentSession.switchProvider',
      fields: switchProviderFields(params),
      conversationWrite: true,
      settledOutcome: (value) => ({
        status: 'succeeded',
        sessionId,
        optionResult: value
      }),
      replay: (_ctx, outcome) =>
        outcome.status === 'succeeded'
          ? readReplayedSwitchResult(outcome.optionResult, params.agent)
          : null,
      run: async () => {
        const record = context.deps.store.getRecord(sessionId)
        if (!record) {
          return {
            ok: false,
            refusal: refuse(
              'agent_session_identity_required',
              { reason: 'recordMissing' },
              'No structured session exists by that id.'
            )
          }
        }
        if (!hostSupportsTargetAgent(context.deps, record, params.agent)) {
          return {
            ok: false,
            refusal: refuse(
              'structured_agent_session_unsupported',
              { reason: 'hostUnsupported' },
              `This execution host cannot run ${params.agent} in native chat.`
            )
          }
        }
        const session = context.sessions.get(sessionId)
        if (!session) {
          return {
            ok: false,
            refusal: refuse(
              'agent_session_identity_required',
              { reason: 'recordMissing' },
              'No structured session exists by that id.'
            )
          }
        }
        if (record.rewind?.phase === 'prepared' || record.rewind?.phase === 'provider-succeeded') {
          return {
            ok: false,
            refusal: refuse(
              'agent_session_operation_invalid',
              { reason: 'rewindUnconfirmed' },
              'Finish the pending rewind before switching agents.'
            )
          }
        }
        if (
          record.conversationCommand?.command === 'clear' &&
          (record.conversationCommand.phase === 'prepared' ||
            record.conversationCommand.state === 'unknown')
        ) {
          return {
            ok: false,
            refusal: refuse(
              'agent_session_operation_invalid',
              { reason: 'conversationCommandInFlight' },
              'Wait for the clear to finish before switching agents.'
            )
          }
        }
        const cleanOptions = filterSupportedSwitchOptions(
          context.deps.agents,
          params.agent,
          params.options
        )
        const permissionMode = resolveCompatiblePermissionMode(
          params.agent,
          params.permissionMode,
          record.permissionMode
        )
        const now = context.now()
        if (params.agent === record.provider) {
          const hadPending = Boolean(record.pendingProviderSwitch)
          let current = hadPending
            ? await context.deps.store.updateRecord(sessionId, {
                kind: 'clear-pending-provider-switch',
                now
              })
            : record
          for (const [key, value] of Object.entries(cleanOptions ?? {})) {
            current = await context.deps.store.updateRecord(sessionId, {
              kind: 'pick-option',
              args: {
                sessionId,
                fence: current.lease.runtimeFence,
                key,
                value,
                models: undefined,
                now
              }
            })
          }
          if (hadPending || cleanOptions) {
            context.publishWorkChanged(sessionId)
          }
          return {
            ok: true,
            value: {
              agent: current.provider,
              applied: hadPending ? 'immediate' : 'unchanged',
              options: current.options ?? {}
            }
          }
        }
        let accountHome: AgentSessionAccountHome
        try {
          accountHome =
            typeof params.accountHome === 'function'
              ? await params.accountHome()
              : params.accountHome
        } catch (error) {
          if (isAgentSessionRefusalError(error)) {
            return { ok: false, refusal: error.refusal }
          }
          throw error
        }
        const stagePending = async (latest: AgentSessionRecord) => {
          const pending: AgentSessionPendingProviderSwitch = {
            provider: params.agent,
            accountHome,
            ...(cleanOptions ? { options: cleanOptions } : {}),
            ...(permissionMode ? { permissionMode } : {}),
            fromProvider: latest.provider,
            requestedAt: now
          }
          await context.deps.store.updateRecord(sessionId, {
            kind: 'stage-provider-switch',
            pending,
            now
          })
          context.publishWorkChanged(sessionId)
          return {
            ok: true as const,
            value: { agent: params.agent, applied: 'pending' as const, options: cleanOptions ?? {} }
          }
        }
        if (await sessionOwesWorkForProviderSwitch(context, sessionId, session)) {
          return stagePending(record)
        }
        if (session.child) {
          await context.stopAgent(sessionId, { cause: 'evict', resting: true })
        }
        const latest = context.deps.store.getRecord(sessionId)
        if (!latest) {
          return {
            ok: false,
            refusal: refuse(
              'agent_session_identity_required',
              { reason: 'recordMissing' },
              'No structured session exists by that id.'
            )
          }
        }
        if (
          session.child !== null ||
          latest.lease.ownerProcess !== null ||
          latest.lease.claimStatus !== 'released' ||
          (await sessionOwesWorkForProviderSwitch(context, sessionId, session))
        ) {
          return stagePending(latest)
        }
        const committed = await commitProviderSwitchOnRecord(context, sessionId, session, latest, {
          provider: params.agent,
          accountHome,
          options: cleanOptions,
          permissionMode
        })
        return {
          ok: true,
          value: {
            agent: committed.provider,
            applied: 'immediate',
            options: committed.options ?? {}
          }
        }
      }
    },
    openForWrite(context, params.envelope)
  )
}
