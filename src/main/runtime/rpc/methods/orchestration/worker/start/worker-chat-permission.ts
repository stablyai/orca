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
  runtime: OrcaRuntimeService,
  start: { agent?: string; permission?: 'full-access' }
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
  const running = saved === 'own' ? launch : (adapter.runningPermissionMode?.(sessionId) ?? launch)
  const pending =
    saved === 'own'
      ? (requiresAcquisition ?? (running !== undefined && running !== saved))
      : requiresAcquisition === true || (running !== undefined && running !== saved)
  const permission: CoordinatorChatPermission = {
    agent: record.provider,
    mode: pending ? 'ask' : saved
  }
  if (start.permission || (permission.mode === 'own' && start.agent !== record.provider)) {
    const ownerTurn = await runningTurnActsForOwner(runtime, host, sessionId)
    if (ownerTurn) {
      return { ...permission, ownerTurn: true }
    }
  }
  return permission
}

/** Require a live turn and either recorded provenance or a message the host owner typed. */
async function runningTurnActsForOwner(
  runtime: OrcaRuntimeService,
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  sessionId: OrcaSessionId
): Promise<boolean> {
  try {
    const recorded = readBotConversationActsFor(runtime, canonicalOrcaSessionId(sessionId))
    const active = (await host.reads.currentWorkAtRest(sessionId))?.activeTurnId()
    if (!active) {
      return false
    }
    const { turn } = await readBotTurn(
      runtime,
      runtime.getOrchestrationDb(),
      sessionId,
      undefined,
      {
        latestOnly: true
      }
    )
    return (
      turn.rootItemId !== null &&
      (recorded !== undefined || turn.typedByOwner === true) &&
      turnActsForOwner(turn) &&
      (await host.reads.currentWorkAtRest(sessionId))?.activeTurnId() === active
    )
  } catch {
    return false
  }
}
