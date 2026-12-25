import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  getManagedAgentHookTarget,
  isManagedAgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { refreshPolytokenProfile } from './agent-home-login-shell'
import { localPolytokenHookPath } from '../../polytoken/polytoken-launch-roots'
import { recordManagedHookInstallFailure } from './install-telemetry'
import { detectLocalManagedAgentCliPresence } from './local-agent-cli-presence'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'
import { lastHookOutcome } from './managed-agent-hook-status-report'

type LaunchHookSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>

const pendingInstalls = new Map<string, Promise<void>>()

async function installForLaunch(
  getSettings: () => LaunchHookSettings,
  agent: AgentHookTarget,
  settings: LaunchHookSettings
): Promise<void> {
  try {
    const target = getManagedAgentHookTarget(agent)
    const shouldHydrateShellPath = hasAppEnvironment() && getAppEnvironment().isPackaged()
    const presence = await detectLocalManagedAgentCliPresence(target ? [target] : [], settings, {
      shouldHydrateShellPath
    })
    if (presence[agent]?.state !== 'found') {
      return
    }
    const { installManagedAgentHooks } = await import('./managed-agent-hook-controls')
    await installManagedAgentHooks(settings, {
      agents: [agent],
      shouldHydrateShellPath,
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: (candidate) => isAgentStatusHooksEnabledForAgent(getSettings(), candidate)
    })
  } catch (error) {
    console.warn('[agent-hooks] failed to install managed hooks for agent launch:', error)
  }
}

export async function reconcileManagedAgentHooksForLaunch(
  getSettings: () => LaunchHookSettings,
  agent: TuiAgent,
  runsInWsl: () => boolean,
  prepared?: SleepingAgentLaunchConfig
): Promise<void> {
  const live = getSettings()
  if (
    // Codex installs its hooks in its own launch preparation.
    agent === 'codex' ||
    !isManagedAgentHookTarget(agent) ||
    !isAgentStatusHooksEnabledForAgent(live, agent)
  ) {
    return
  }
  const previous = lastHookOutcome(agent)
  const retry = previous?.skipReason === 'cli_not_found'
  const checkProfile =
    agent === 'polytoken' && (previous?.state === 'installed' || previous?.state === 'error')
  if ((!retry && !checkProfile) || runsInWsl()) {
    return
  }
  // Only the launch inputs are pinned. Admission must stay live, including during publication.
  const settings =
    prepared && agent === 'polytoken'
      ? {
          ...live,
          agentCmdOverrides: { polytoken: prepared.agentCommand },
          agentDefaultEnv: { polytoken: prepared.agentEnv }
        }
      : live
  let key: string = agent
  if (agent === 'polytoken') {
    await refreshPolytokenProfile()
    const path = localPolytokenHookPath(settings)
    if (!path || (!retry && path === previous?.configPath)) {
      return
    }
    key = path
  }
  const task =
    pendingInstalls.get(key) ??
    installForLaunch(getSettings, agent, settings).finally(() => pendingInstalls.delete(key))
  pendingInstalls.set(key, task)
  await task
}
