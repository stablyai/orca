import { isAgentHookInstallFailure } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { Store } from '../../persistence/loading-store/store'
import { isHookStartupQuitting } from './agent-hook-birth-proof'
import { publishAgentHookResult } from './agent-hook-enable-result'
import { bindFirstCliLaunch } from './first-cli-launch-hook-notice'
import { installManagedAgentHooks } from './managed-agent-hook-controls'
import { wasPluginStatusWritten } from './plugin-status-write'

/** Desktop wiring: the targeted managed install that verifies a first launch, published to the rows. */
export function bindDesktopFirstCliLaunch(store: Store): void {
  bindFirstCliLaunch({
    store,
    verify: async (agent) => {
      // Plugin agents get Orca's status plugin during launch preparation; unknown stays armed.
      if (!isAgentHookTarget(agent)) {
        return wasPluginStatusWritten(agent) ? 'installed' : null
      }
      const [status] = await installManagedAgentHooks(store.getSettings(), {
        agents: [agent],
        shouldHydrateShellPath: getAppEnvironment().isPackaged(),
        shouldContinue: (target) =>
          !isHookStartupQuitting(store) &&
          isAgentStatusHooksEnabledForAgent(store.getSettings(), target)
      })
      if (status) {
        publishAgentHookResult(store, [status])
      }
      return status?.state === 'installed'
        ? 'installed'
        : status && isAgentHookInstallFailure(status)
          ? status
          : null
    }
  })
}
