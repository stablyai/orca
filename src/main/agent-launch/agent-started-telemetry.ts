/** Accept newer clients’ launch-source labels as unknown rather than blocking the launch. */

import { tuiAgentToAgentKind } from '../../shared/agent-status/identity/agent-kind'
import {
  isAgentRpcCaller,
  type RpcCallerIdentity
} from '../runtime/rpc/callers/rpc-caller-identity'
import { launchSourceSchema } from '../../shared/telemetry/schemas/telemetry-property-schemas'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { WorktreeStartupLaunch } from '../../shared/worktree/creation/launch-types'

export function agentStartedTelemetry(
  agent: TuiAgent,
  launchSource: string | undefined
): NonNullable<WorktreeStartupLaunch['telemetry']> {
  const parsed = launchSourceSchema.safeParse(launchSource)
  return {
    agent_kind: tuiAgentToAgentKind(agent),
    launch_source: parsed.success ? parsed.data : 'unknown',
    request_kind: 'new'
  }
}

/** A phone's own label names the desktop surface it mirrors; the host knows the caller is the phone. */
export function callerLaunchSource(
  caller: { clientKind?: 'mobile' | 'runtime'; caller?: RpcCallerIdentity },
  launchSource?: string
): string | undefined {
  if (caller.clientKind === 'mobile' && !isAgentRpcCaller(caller.caller)) {
    return 'mobile'
  }
  if ((launchSource && launchSource !== 'unknown') || !caller.caller) {
    return launchSource
  }
  return isAgentRpcCaller(caller.caller) ? 'cli' : 'user'
}
