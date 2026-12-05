import type { AgentSessionWireRefusal } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import type { StructuredAgentSessionAttachLock } from '../acquisition/structured-agent-session-attach-lock'
import type { StructuredAgentSessionProviderChildIdentity } from '../host/structured-agent-session-host-types'
import { providerChildExitProven } from '../host/structured-agent-session-provider-child'
import type { StructuredAgentSessionResumeOutcome } from './structured-agent-session-agent-start'

/** The session omits Auto, or a CLI check failed, which Auto's own minimum version may be. */
function refusalRefusesAuto(
  refusal: Pick<AgentSessionWireRefusal, 'code' | 'details'> | undefined
): boolean {
  if (refusal?.code !== 'agent_session_operation_invalid') {
    return false
  }
  const details = refusal.details
  return (
    details?.reason === 'autoPermissionUnavailable' ||
    (details?.reason === 'attachFailed' && details.agentInstallation !== undefined)
  )
}

/** A pre-spawn CLI check refuses the acquisition; agy's handshake fails the opened child. */
function outcomeRefusedAuto(result: StructuredAgentSessionResumeOutcome): boolean {
  if (result.ok || result.aborted || result.expired) {
    return false
  }
  return (
    refusalRefusesAuto(result.refusal) ||
    result.failure?.kind === 'autoPermissionUnavailable' ||
    refusalRefusesAuto(result.failure?.refusal)
  )
}

/** Once the chat has started, its mode may be a person's pick, which still fails visibly. */
function firstStartInAuto(
  record: AgentSessionRecord | null | undefined
): record is AgentSessionRecord {
  return record?.permissionMode === 'auto' && record.providerHandleChain.length === 0
}

/** Refused Auto that Orca chose for a first start becomes Ask, which the next attempt launches. */
export async function fallBackFromRefusedAuto(
  context: Pick<StructuredAgentSessionAttachContext, 'deps' | 'now' | 'publishStatus' | 'sessions'>,
  sessionId: string,
  result: StructuredAgentSessionResumeOutcome,
  lock: Pick<StructuredAgentSessionAttachLock, 'commit'>,
  opened: StructuredAgentSessionProviderChildIdentity | null
): Promise<boolean> {
  if (
    !outcomeRefusedAuto(result) ||
    !firstStartInAuto(context.deps.store.getRecord(sessionId)) ||
    !context.deps.autoFallsBackToAsk?.(sessionId)
  ) {
    return false
  }
  return lock.commit(async () => {
    const record = context.deps.store.getRecord(sessionId)
    if (
      !firstStartInAuto(record) ||
      (opened !== null && !providerChildExitProven(context.sessions.get(sessionId), opened))
    ) {
      return false
    }
    try {
      await context.deps.store.replaceSessionOptions({
        sessionId,
        fence: record.lease.runtimeFence,
        permissionMode: 'ask',
        now: context.now()
      })
    } catch (error) {
      context.deps.logger.warn('starting in Ask after a refused Auto failed', {
        scope: 'agent-start',
        sessionId,
        error
      })
      return false
    }
    context.deps.logger.warn('the first start in Auto was refused; it starts again in Ask', {
      scope: 'agent-start',
      sessionId,
      agent: record.provider
    })
    context.publishStatus(sessionId)
    return true
  })
}
