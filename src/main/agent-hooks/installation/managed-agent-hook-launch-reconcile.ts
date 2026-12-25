import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  getManagedAgentHookTarget,
  isManagedAgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { localPolytokenHookPath } from '../../polytoken/polytoken-launch-roots'
import { recordManagedHookInstallFailure } from './install-telemetry'
import { detectLocalManagedAgentCliPresence } from './local-agent-cli-presence'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'
import { lastHookOutcome } from './managed-agent-hook-status-report'

type LaunchHookSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>

const pendingByAgent = new Map<AgentHookTarget, Promise<void>>()

async function installForLaunch(
  getSettings: () => LaunchHookSettings,
  agent: AgentHookTarget
): Promise<void> {
  try {
    const target = getManagedAgentHookTarget(agent)
    const shouldHydrateShellPath = hasAppEnvironment() && getAppEnvironment().isPackaged()
    const presence = await detectLocalManagedAgentCliPresence(
      target ? [target] : [],
      getSettings(),
      { shouldHydrateShellPath }
    )
    if (presence[agent]?.state !== 'found') {
      return
    }
    const { installManagedAgentHooks } = await import('./managed-agent-hook-controls')
    await installManagedAgentHooks(getSettings(), {
      agents: [agent],
      shouldHydrateShellPath,
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: (candidate) => isAgentStatusHooksEnabledForAgent(getSettings(), candidate)
    })
  } catch (error) {
    console.warn('[agent-hooks] failed to install managed hooks for agent launch:', error)
  }
}

function needsLaunchInstall(
  agent: AgentHookTarget,
  getSettings: () => LaunchHookSettings
): boolean {
  const previous = lastHookOutcome(agent)
  if (previous?.skipReason === 'cli_not_found') {
    return true
  }
  if (agent !== 'polytoken' || (previous?.state !== 'installed' && previous?.state !== 'error')) {
    return false
  }
  const current = localPolytokenHookPath(getSettings())
  return current !== null && current !== previous.configPath
}

export async function reconcileManagedAgentHooksForLaunch(
  getSettings: () => LaunchHookSettings,
  agent: TuiAgent,
  runsInWsl: () => boolean
): Promise<void> {
  if (
    // Codex installs its hooks in its own launch preparation.
    agent === 'codex' ||
    !isManagedAgentHookTarget(agent) ||
    !needsLaunchInstall(agent, getSettings) ||
    !isAgentStatusHooksEnabledForAgent(getSettings(), agent) ||
    // An agent in WSL reads the distro's hooks, not this home's.
    runsInWsl()
  ) {
    return
  }
  const task =
    pendingByAgent.get(agent) ??
    installForLaunch(getSettings, agent).finally(() => pendingByAgent.delete(agent))
  pendingByAgent.set(agent, task)
  await task
}
