import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isManagedAgentHookTarget } from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'

type LaunchHookSettings = Parameters<typeof isAgentStatusHooksEnabledForAgent>[0]

const pendingByAgent = new Map<AgentHookTarget, Promise<void>>()

async function reconcileAgent(
  getSettings: () => LaunchHookSettings,
  agent: AgentHookTarget,
  shouldHydrateShellPath: boolean
): Promise<void> {
  try {
    const [{ MANAGED_AGENT_HOOK_STATUS_READERS }, { installManagedAgentHooks }] = await Promise.all(
      [import('./managed-agent-hook-registry'), import('./managed-agent-hook-controls')]
    )
    const readStatus = MANAGED_AGENT_HOOK_STATUS_READERS.find(([target]) => target === agent)?.[1]
    if ((await readStatus?.())?.state !== 'not_installed') {
      return
    }
    await installManagedAgentHooks(getSettings(), {
      agents: [agent],
      shouldHydrateShellPath,
      shouldContinue: (target) => isAgentStatusHooksEnabledForAgent(getSettings(), target)
    })
  } catch (error) {
    console.warn('[agent-hooks] failed to reconcile managed hooks for agent launch:', error)
  }
}

export async function reconcileManagedAgentHooksForLaunch(
  getSettings: () => LaunchHookSettings,
  agent: TuiAgent
): Promise<void> {
  if (
    !isManagedAgentHookTarget(agent) ||
    !isAgentStatusHooksEnabledForAgent(getSettings(), agent)
  ) {
    return
  }
  const shouldHydrateShellPath = hasAppEnvironment() && getAppEnvironment().isPackaged()
  const task =
    pendingByAgent.get(agent) ??
    reconcileAgent(getSettings, agent, shouldHydrateShellPath).finally(() =>
      pendingByAgent.delete(agent)
    )
  pendingByAgent.set(agent, task)
  await task
}
