import { isTeamBlockedOptInOwnRecord } from '#shared/agent-launch/permissions/agent-full-access-policy'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import type { StructuredAgentSessionAttachLock } from '../acquisition/structured-agent-session-attach-lock'
import { continuingStructuredAgentSessionCompilerPermission } from '../delivery/structured-agent-session-handing-over'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-support'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'

/** null for unregistered agents or agents without permission modes. */
export async function structuredAgentSessionLaunchPermission(
  deps: Pick<StructuredAgentSessionHostDeps, 'agents' | 'isReadOnlySession'>,
  record: Pick<
    AgentSessionRecord,
    'sessionId' | 'provider' | 'permissionMode' | 'permissionModeOrigin'
  >
): Promise<AgentChatPermissionChoice | null> {
  return structuredAgentSessionImmediatePermission(deps, record)
}

/** A synchronous admission read for providers whose modes need no model-catalog evidence. */
export function structuredAgentSessionImmediatePermission(
  deps: Pick<StructuredAgentSessionHostDeps, 'agents' | 'isReadOnlySession'>,
  record: Pick<
    AgentSessionRecord,
    'sessionId' | 'provider' | 'permissionMode' | 'permissionModeOrigin'
  >
): AgentChatPermissionChoice | null {
  const support = agentChatPermissionModes(record.provider)
  if (!support || !deps.agents.definition(record.provider)) {
    return null
  }
  // A read-only run (a look or a tidy-up) launches asking whatever its chat chose, and Orca's
  // allow-list answers its approvals only under Ask; reading the chat's mode would replace it.
  return isTeamBlockedOptInOwnRecord(record) || deps.isReadOnlySession?.(record.sessionId)
    ? 'ask'
    : savedChatPermissionMode(support, record.permissionMode)
}

/** Only the exact live, positively unwritten input pins its acquisition compiler to Auto. */
export function structuredAgentSessionInputCompilerPermission(
  journal: Parameters<typeof continuingStructuredAgentSessionCompilerPermission>[0] | undefined,
  startedFor?: string
): 'auto' | undefined {
  return journal && startedFor
    ? continuingStructuredAgentSessionCompilerPermission(journal, startedFor)
    : undefined
}

/** Read the live continuation at invocation, before ordinary asynchronous launch resolution. */
export function structuredAgentSessionAttachPermission(
  context: Pick<StructuredAgentSessionAttachContext, 'deps' | 'sessions'>,
  options: { startedFor?: string },
  lock: Pick<StructuredAgentSessionAttachLock, 'wait'>
): (record: AgentSessionRecord) => Promise<AgentChatPermissionChoice | undefined> {
  return async (record) =>
    structuredAgentSessionInputCompilerPermission(
      context.sessions.get(record.sessionId)?.journal,
      options.startedFor
    ) ??
    (await lock.wait(structuredAgentSessionLaunchPermission(context.deps, record))) ??
    undefined
}
