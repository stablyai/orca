import type { WorktreeModelStartupEnvironment } from './runtime-worktree-model-startup'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  isTuiAgentEnabled,
  pickTuiAgent
} from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { getRepoSshConnectionId } from '../../../../shared/execution-host/execution-host'
import { agentCommandOverrideDetectionOptions } from '../../../preflight/installed-agent-detection'

/** Choose requested, default or execution-host-detected agent; null means no agent. */
export async function resolveWorktreeStartupDraftAgent(
  environment: {
    repo: WorktreeModelStartupEnvironment['repo']
    settings: ReturnType<RuntimeStore['getSettings']>
  } & { requestedAgent?: TuiAgent }
): Promise<TuiAgent | null> {
  const { repo, settings } = environment
  const preferredAgent = environment.requestedAgent ?? settings.defaultTuiAgent
  // Blank explicitly requests a shell; linked drafts must not auto-pick an agent.
  if (preferredAgent === 'blank') {
    return null
  }
  if (isTuiAgent(preferredAgent) && isTuiAgentEnabled(preferredAgent, settings.disabledTuiAgents)) {
    return preferredAgent
  }
  let detected: string[] = []
  // Detect on the execution host; raw connectionId misses executionHostId-only SSH repos.
  const sshConnectionId = getRepoSshConnectionId(repo)
  try {
    // Sparse launch environments may lack host detection dependencies.
    // Disabled agents cannot be picked here, so background detection never probes them (#34635).
    const { detectAgentsOnHost } = await import('../../../preflight/workspace-agent-detection')
    detected = await detectAgentsOnHost(
      sshConnectionId ? { kind: 'ssh', connectionId: sshConnectionId } : { kind: 'local' },
      {
        disabledTuiAgents: settings.disabledTuiAgents,
        ...agentCommandOverrideDetectionOptions(settings.agentCmdOverrides)
      }
    )
  } catch {
    detected = []
  }
  return pickTuiAgent(null, detected.filter(isTuiAgent), settings.disabledTuiAgents)
}
