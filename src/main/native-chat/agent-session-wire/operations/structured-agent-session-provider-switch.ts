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
  filterSupportedSwitchOptions,
  resolveCompatiblePermissionMode
} from './structured-agent-session-provider-handoff'
import {
  commitProviderSwitchOnRecord,
  hostSupportsTargetAgent,
  sessionOwesWorkForProviderSwitch,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'

export {
  commitPendingStructuredAgentSessionProviderSwitch,
  createHostProviderSwitchHooks,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'

export type SwitchStructuredAgentSessionProviderParams = {
  envelope: AgentSessionMutationEnvelope
  agent: StructuredAgentId
  accountHome: AgentSessionAccountHome
  options?: Readonly<Record<string, string>>
  permissionMode?: string
}

const recordMissingRefusal = () => ({
  ok: false as const,
  refusal: refuse(
    'agent_session_identity_required',
    { reason: 'recordMissing' },
    'No structured session exists by that id.'
  )
})

export async function switchStructuredAgentSessionProvider(
  context: ProviderSwitchHostContext,
  _caller: StructuredAgentSessionCaller,
  params: SwitchStructuredAgentSessionProviderParams
): Promise<AgentSessionMutationResult<AgentSessionSwitchProviderResult>> {
  const { sessionId } = params.envelope
  return context.serialize(sessionId, async () => {
    let record: AgentSessionRecord
    try {
      const writable = context.deps.store.requireWritableRecord(sessionId)
      if (!writable) {
        return recordMissingRefusal()
      }
      record = writable
    } catch (error) {
      if (isAgentSessionRefusalError(error)) {
        return { ok: false, refusal: error.refusal }
      }
      throw error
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
    const session = await context.openConversation(sessionId)
    if (!session) {
      return recordMissingRefusal()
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
        replayed: false,
        fence: current.lease.runtimeFence,
        cursor: session.journal.cursor(),
        value: {
          agent: current.provider,
          applied: hadPending ? 'immediate' : 'unchanged',
          options: current.options ?? {}
        }
      }
    }
    const stagePending = async (latest: AgentSessionRecord) => {
      const pending: AgentSessionPendingProviderSwitch = {
        provider: params.agent,
        accountHome: params.accountHome,
        ...(cleanOptions ? { options: cleanOptions } : {}),
        ...(permissionMode ? { permissionMode } : {}),
        fromProvider: latest.provider,
        requestedAt: now
      }
      const staged = await context.deps.store.updateRecord(sessionId, {
        kind: 'stage-provider-switch',
        pending,
        now
      })
      context.publishWorkChanged(sessionId)
      return {
        ok: true as const,
        replayed: false,
        fence: staged.lease.runtimeFence,
        cursor: session.journal.cursor(),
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
      return recordMissingRefusal()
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
      accountHome: params.accountHome,
      options: cleanOptions,
      permissionMode
    })
    return {
      ok: true,
      replayed: false,
      fence: committed.lease.runtimeFence,
      cursor: session.journal.cursor(),
      value: { agent: committed.provider, applied: 'immediate', options: committed.options ?? {} }
    }
  })
}
