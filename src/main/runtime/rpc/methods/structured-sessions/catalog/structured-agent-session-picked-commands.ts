import type { AgentSessionCommandsResult } from '../../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { hostSupportsTargetAgent } from '../../../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-switch-commit'
import {
  queuedPickApprovalRefusal,
  queuedPickPermissionMode
} from '../../../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import { AT_REST_COMMANDS_READ_BUDGET_MS } from '../../../../../native-chat/agent-session-wire/options/at-rest-command-catalog'
import { foundAgentSessionRecord } from '../../../../agent-session/records/agent-session-record-founding'
import type { OrcaRuntimeService } from '../../../../orca-runtime'

/** A draft pick has no live session yet. Only the folder carries over to its catalog. */
export async function readPickedAgentCommands(
  host: StructuredAgentSessionHost,
  runtime: Pick<OrcaRuntimeService, 'resolveStructuredAgentAccountHome'>,
  sessionId: string,
  { agent, permissionMode }: Pick<StructuredAgentSessionTargetSelection, 'agent' | 'permissionMode'>
): Promise<AgentSessionCommandsResult> {
  const record = host.deps.store.getRecord(sessionId)
  if (!record) {
    return {}
  }
  if (record.provider === agent) {
    const reply = await host.readCommands(sessionId, true)
    return host.sessionAgent(sessionId) === agent ? reply : {}
  }
  const catalog = host.deps.agents.registration(agent)?.adapter.atRestCommands
  if (
    !isAgentSessionProviderSwitchReleased() ||
    !catalog ||
    !hostSupportsTargetAgent(host.deps, record, agent) ||
    // The send refuses this pick, so its agent's list would offer commands that never run.
    queuedPickApprovalRefusal(agent, record) !== undefined
  ) {
    return {}
  }
  const { location, launchDirectory, launchDirectoryIsCanonical } = record
  let accountHome: Awaited<ReturnType<typeof runtime.resolveStructuredAgentAccountHome>>
  try {
    accountHome = await runtime.resolveStructuredAgentAccountHome(agent, 'catalog', {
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
    {
      sessionId,
      location,
      launchDirectory,
      launchDirectoryIsCanonical,
      provider: agent,
      accountHome
    },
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
