import { AGENT_SESSION_FOUNDING_FENCE } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  type AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { portableRewindContextId } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { normalizeAgentSessionConversationName } from '../../../../shared/agent-session/conversation-naming/agent-session-conversation-name'

export type AgentSessionRecordIdentity = Pick<
  AgentSessionRecord,
  | 'sessionId'
  | 'location'
  | 'provider'
  | 'accountHome'
  | 'options'
  | 'launchArgs'
  | 'launchDirectory'
  | 'forkedFrom'
  | 'movedFrom'
  | 'conversationName'
  | 'conversationNameSource'
  | 'launchedByAgent'
  | 'parentSessionId'
  | 'ephemeral'
> & { localCopy?: true }

export function agentSessionRecordIdentityFields(
  identity: AgentSessionRecordIdentity,
  now: number
) {
  // Wire options carry permission mode; records store it separately.
  const { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permissionMode, ...options } =
    identity.options ?? {}
  const conversationName = normalizeAgentSessionConversationName(identity.conversationName)
  return {
    schemaVersion: AGENT_SESSION_RECORD_SCHEMA_VERSION,
    sessionId: identity.sessionId,
    location: identity.location,
    provider: identity.provider,
    accountHome: identity.accountHome,
    // Released versions hand over the history of a context named this way.
    ...(identity.movedFrom ? { movedFrom: identity.movedFrom } : {}),
    ...(identity.movedFrom || identity.localCopy
      ? {
          providerContextBoundary: {
            operationId: portableRewindContextId(`move-${identity.sessionId}`),
            afterFence: 0,
            clearedAt: now
          }
        }
      : {}),
    ...(identity.forkedFrom ? { forkedFrom: identity.forkedFrom } : {}),
    ...(Object.keys(options).length > 0 ? { options } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    ...(identity.launchArgs ? { launchArgs: [...identity.launchArgs] } : {}),
    // /clear retains its tab and launch directory.
    ...(identity.launchDirectory ? { launchDirectory: identity.launchDirectory } : {}),
    ...(conversationName ? { conversationName } : {}),
    ...(conversationName && identity.conversationNameSource
      ? { conversationNameSource: identity.conversationNameSource }
      : {}),
    ...(identity.launchedByAgent ? { launchedByAgent: true as const } : {}),
    ...(identity.parentSessionId ? { parentSessionId: identity.parentSessionId } : {}),
    ...(identity.ephemeral ? { ephemeral: true as const } : {}),
    createdAt: now,
    updatedAt: now
  }
}

/** An empty handle chain starts a fresh conversation on first send rather than resuming one. */
export function foundAgentSessionRecord(
  identity: AgentSessionRecordIdentity,
  lease: { claimKeyId: string; now: number }
): AgentSessionRecord {
  return {
    ...agentSessionRecordIdentityFields(identity, lease.now),
    providerHandleChain: [],
    lease: {
      sessionId: identity.sessionId,
      runtimeKind: 'native',
      // Wire expected fences must be positive; zero cannot represent a founded record.
      runtimeFence: AGENT_SESSION_FOUNDING_FENCE,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: lease.now,
      lastRenewedAt: lease.now,
      handoffOperationId: null,
      claimKeyId: lease.claimKeyId,
      claimStatus: 'released',
      unreconciled: false,
      deathEvidence: null
    }
  }
}
