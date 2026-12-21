import { isAgentHookInstallFailure } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isHookStartupQuitting } from './agent-hook-birth-proof'
import { sendAgentHookEnableResult } from './agent-hook-enable-result'
import { bindFirstCliLaunch, type FirstCliLaunchStore } from './first-cli-launch-hook-notice'
import { installManagedAgentHooks } from './managed-agent-hook-controls'

/** Desktop wiring: the targeted managed install that verifies a first launch, and row failures. */
export function bindDesktopFirstCliLaunch(store: FirstCliLaunchStore): void {
  bindFirstCliLaunch({
    store,
    // Plugin agents install during launch preparation, so their committed launch is their result.
    verify: async (agent) => {
      if (!isAgentHookTarget(agent)) {
        return 'installed'
      }
      const [status] = await installManagedAgentHooks(store.getSettings(), {
        agents: [agent],
        shouldHydrateShellPath: getAppEnvironment().isPackaged(),
        shouldContinue: (target) =>
          !isHookStartupQuitting(store) &&
          isAgentStatusHooksEnabledForAgent(store.getSettings(), target)
      })
      return status?.state === 'installed'
        ? 'installed'
        : status && isAgentHookInstallFailure(status)
          ? status
          : null
    },
    reportFailure: (status) => sendAgentHookEnableResult([status.agent], [status])
  })
}
