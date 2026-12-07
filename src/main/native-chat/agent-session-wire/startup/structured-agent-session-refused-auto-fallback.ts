import type { AgentSessionWireRefusal } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import type { StructuredAgentSessionAttachLock } from '../acquisition/structured-agent-session-attach-lock'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChildIdentity
} from '../host/structured-agent-session-host-types'
import { providerChildExitProven } from '../host/structured-agent-session-provider-child'
import type { StructuredAgentSessionResumeOutcome } from './structured-agent-session-agent-start'

type AutoVersionFallback = StructuredAgentSessionHostDeps['autoVersionFallback']

const fellBackToAsk = new WeakSet<StructuredAgentSessionHostSession>()

/** This process lowered the open conversation's refused first-start Auto to Ask. */
export function firstStartFellBackToAsk(
  session: StructuredAgentSessionHostSession | null
): boolean {
  return session !== null && fellBackToAsk.has(session)
}

/** The session omits Auto, or the CLI meets its launch floor and predates only Auto's version gate. */
function refusalRefusesAuto(
  refusal: Pick<AgentSessionWireRefusal, 'code' | 'details'> | undefined,
  autoVersionFallback: AutoVersionFallback
): boolean {
  if (refusal?.code !== 'agent_session_operation_invalid') {
    return false
  }
  const details = refusal.details
  if (details?.reason === 'autoPermissionUnavailable') {
    return true
  }
  const installation = details?.reason === 'attachFailed' ? details.agentInstallation : undefined
  return (
    installation !== undefined &&
    autoVersionFallback?.(
      installation.agent,
      installation.installedVersion,
      installation.minimumVersion
    ) === true
  )
}

/** A pre-spawn CLI check refuses the acquisition; agy's handshake fails the opened child. */
function outcomeRefusedAuto(
  result: StructuredAgentSessionResumeOutcome,
  autoVersionFallback: AutoVersionFallback
): boolean {
  if (result.ok || result.aborted || result.expired) {
    return false
  }
  return (
    refusalRefusesAuto(result.refusal, autoVersionFallback) ||
    result.failure?.kind === 'autoPermissionUnavailable' ||
    refusalRefusesAuto(result.failure?.refusal, autoVersionFallback)
  )
}

/** Once the chat has started, been cleared or switched agents, its mode may be a person's pick. */
function firstStartInAuto(
  record: AgentSessionRecord | null | undefined
): record is AgentSessionRecord {
  return (
    record?.permissionMode === 'auto' &&
    record.providerHandleChain.length === 0 &&
    record.providerContextBoundary === undefined &&
    record.providerSwitchedAtFence === undefined
  )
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
    !outcomeRefusedAuto(result, context.deps.autoVersionFallback) ||
    !firstStartInAuto(context.deps.store.getRecord(sessionId)) ||
    !context.deps.autoFallsBackToAsk?.(sessionId)
  ) {
    return false
  }
  return lock.commit(async () => {
    const record = context.deps.store.getRecord(sessionId)
    const session = context.sessions.get(sessionId)
    if (
      !firstStartInAuto(record) ||
      (opened !== null && !providerChildExitProven(session, opened))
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
    if (session) {
      fellBackToAsk.add(session)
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
