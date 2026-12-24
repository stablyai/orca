import { AGENT_SESSION_FOUNDING_FENCE } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  type AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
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
  | 'conversationName'
  | 'conversationNameSource'
>

export function agentSessionRecordIdentityFields(
  identity: AgentSessionRecordIdentity,
  now: number
) {
  const {
    [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permissionMode,
    rememberedServiceTier,
    ...picks
  } = identity.options ?? {}
  // The client's explicit speed wins when it overlays the host's interactive seed.
  const recalled =
    identity.provider === 'codex' &&
    picks.model &&
    rememberedServiceTier &&
    picks.serviceTier === undefined &&
    picks.fastMode === undefined
  const options = recalled ? { ...picks, serviceTier: rememberedServiceTier } : picks
  const conversationName = normalizeAgentSessionConversationName(identity.conversationName)
  return {
    schemaVersion: AGENT_SESSION_RECORD_SCHEMA_VERSION,
    sessionId: identity.sessionId,
    location: identity.location,
    provider: identity.provider,
    accountHome: identity.accountHome,
    ...(identity.forkedFrom ? { forkedFrom: identity.forkedFrom } : {}),
    ...(Object.keys(options).length > 0 ? { options } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    ...(recalled ? { serviceTierFromMemory: true as const } : {}),
    ...(identity.launchArgs ? { launchArgs: [...identity.launchArgs] } : {}),
    // /clear retains its tab and launch directory.
    ...(identity.launchDirectory ? { launchDirectory: identity.launchDirectory } : {}),
    ...(conversationName ? { conversationName } : {}),
    ...(conversationName && identity.conversationNameSource
      ? { conversationNameSource: identity.conversationNameSource }
      : {}),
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
