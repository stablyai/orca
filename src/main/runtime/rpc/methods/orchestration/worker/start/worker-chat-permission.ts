import type { AgentChatPermissionChoice } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { readBotConversationActsFor } from '../../../../../../bots/bot-conversation-acts-for'
import { turnActsForOwner } from '../../../../../../bots/bot-request-asker'
import { canonicalOrcaSessionId } from '../../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { readBotTurn } from '../../messaging/bot-recipient'

export type CoordinatorChatPermission = {
  agent: string
  mode: AgentChatPermissionChoice
  /** The coordinator's running turn acts for the owner, as Orca verified it. */
  ownerTurn?: true
}

export async function snapshotCoordinatorChatPermission(
  caller: OrchestrationEntryCaller | undefined,
  runtime: OrcaRuntimeService
): Promise<CoordinatorChatPermission | undefined> {
  const session = sessionCallerOf(caller)
  const host = session && getStructuredAgentSessionHost()
  if (!session || !host) {
    return undefined
  }
  const { sessionId } = session
  const record = host.deps.store.getRecord(sessionId)
  if (!record) {
    return undefined
  }
  const support = agentChatPermissionModes(record.provider)
  if (!support) {
    return undefined
  }
  const saved = savedChatPermissionMode(support, record.permissionMode)
  const { adapter } = host.deps
  const launch = host.reads.childLaunchPermissionMode(sessionId)
  const requiresAcquisition = adapter.permissionModeRequiresAcquisition?.(sessionId, saved)
  if (saved === 'own') {
    const pending = requiresAcquisition ?? (launch !== undefined && launch !== 'own')
    const permission: CoordinatorChatPermission = {
      agent: record.provider,
      mode: pending ? 'ask' : saved
    }
    return !pending && (await runningTurnActsForOwner(runtime, sessionId))
      ? { ...permission, ownerTurn: true }
      : permission
  }
  const running = adapter.runningPermissionMode?.(sessionId) ?? launch
  const pending = requiresAcquisition === true || (running !== undefined && running !== saved)
  return { agent: record.provider, mode: pending ? 'ask' : saved }
}

/** Only the turn running now authorizes: no record, no opening message, or any doubt reads as not the owner. */
async function runningTurnActsForOwner(
  runtime: OrcaRuntimeService,
  sessionId: OrcaSessionId
): Promise<boolean> {
  if (!readBotConversationActsFor(runtime, canonicalOrcaSessionId(sessionId))) {
    return false
  }
  try {
    const { turn } = await readBotTurn(runtime, runtime.getOrchestrationDb(), sessionId)
    return turn.rootItemId !== null && turnActsForOwner(turn)
  } catch {
    return false
  }
}
