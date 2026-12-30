import type { AgentSessionCommandsResult } from '../../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { isProviderSwitchAllowedForRecord } from '../../../../../native-chat/agent-session-wire/operations/structured-agent-session-direct-switch'
import { hostSupportsTargetAgent } from '../../../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-switch-commit'
import {
  queuedPickApprovalRefusal,
  queuedPickPermissionMode
} from '../../../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import { AT_REST_COMMANDS_READ_BUDGET_MS } from '../../../../../native-chat/agent-session-wire/options/at-rest-command-catalog'
import { foundAgentSessionRecord } from '../../../../agent-session/records/agent-session-record-founding'
import type { StructuredChatHost } from '../../../../session-tabs/chat/structured-chat-host-contract'

/** A draft pick has no live session yet. Only the folder carries over to its catalog. */
export async function readPickedAgentCommands(
  host: StructuredAgentSessionHost,
  chatHost: Pick<StructuredChatHost, 'resolveStructuredAgentAccountHome'>,
  sessionId: string,
  { agent, permissionMode }: Pick<StructuredAgentSessionTargetSelection, 'agent' | 'permissionMode'>
): Promise<AgentSessionCommandsResult> {
  const record = host.deps.store.getRecord(sessionId)
  if (!record) {
    return {}
  }
  if (record.provider === agent) {
    const reply = await host.reads.readCommands(sessionId, true)
    return host.reads.sessionAgent(sessionId) === agent ? reply : {}
  }
  const catalog = host.deps.agents.registration(agent)?.adapter.atRestCommands
  if (
    // A bot chat may switch before the release, so its pick's commands are real ones.
    !isProviderSwitchAllowedForRecord(host.deps, record) ||
    !catalog ||
    !hostSupportsTargetAgent(host.deps, record, agent) ||
    // The send refuses this pick, so its agent's list would offer commands that never run.
    queuedPickApprovalRefusal(agent, record) !== undefined
  ) {
    return {}
  }
  const { location, launchDirectory } = record
  let accountHome: Awaited<ReturnType<typeof chatHost.resolveStructuredAgentAccountHome>>
  try {
    accountHome = await chatHost.resolveStructuredAgentAccountHome(agent, 'catalog', {
      location,
      launchDirectory,
      permissionMode: queuedPickPermissionMode(
        agent,
        permissionMode,
        record,
        host.deps.configuredPermissionMode
      )
    })
  } catch {
    // An account the pick can't use (signed out, removed) won't resolve on a retry either.
    return {}
  }
  const picked = foundAgentSessionRecord(
    { sessionId, location, launchDirectory, provider: agent, accountHome },
    { claimKeyId: record.lease.claimKeyId, now: record.updatedAt }
  )
  const commands = catalog.settled
    ? await catalog.settled(picked, AT_REST_COMMANDS_READ_BUDGET_MS, true)
    : catalog.read(picked)
  const snapshot = catalog.snapshot?.(picked)
  if (snapshot?.retryableFailure) {
    throw new Error('Command discovery unavailable')
  }
  return {
    commands: snapshot ? snapshot.commands : commands,
    commandsPending: snapshot?.commandsPending
  }
}
