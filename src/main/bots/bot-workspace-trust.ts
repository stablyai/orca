import { WORKSPACE_SESSION, WORKSPACE_WORKER } from '../../shared/bots/bot-group'
import { workspaceExecution } from './bot-workspace-execution'
import {
  structuredChatWorkspaceTrustDecision,
  type StructuredChatWorkspaceTrust
} from '../agent-launch/trust/agent-workspace-trust-spawn'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
export function groupLaunchTrust(
  db: () => OrchestrationDbConnection,
  store: () => RuntimeStore,
  agent: string,
  hostLaunchDirectory?: string,
  sessionId?: string
): StructuredChatWorkspaceTrust {
  const groupTarget = () => {
    if (!sessionId?.startsWith(WORKSPACE_SESSION) && !sessionId?.startsWith(WORKSPACE_WORKER)) {
      return
    }
    const { route, identity } = workspaceExecution(db(), sessionId)
    if (
      agent !== 'codex' ||
      identity.agent !== agent ||
      route.target.path !== hostLaunchDirectory
    ) {
      throw new Error('Cannot verify the original group project.')
    }
    return route.target.id
  }
  groupTarget()

  return {
    // A group selection never grants persistent project trust, even with global pre-trust.
    workspaceTrustSettings: () =>
      groupTarget() ? { agentWorkspaceTrustEnabled: false } : store().getSettings(),
    workspaceTrustRepoDecision: (location) =>
      structuredChatWorkspaceTrustDecision(location, store(), groupTarget())
  }
}
