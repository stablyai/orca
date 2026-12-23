import { readAgentHookAdmissionPhase } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'

type RetainedCodexHookService = {
  install: (
    runtimeHomePath: string,
    launchesCodex?: boolean,
    isHooksEnabled?: () => boolean
  ) => AgentHookInstallStatus | Promise<AgentHookInstallStatus>
  refreshRuntimeUserHooks: (
    runtimeHomePath: string
  ) => AgentHookInstallStatus | Promise<AgentHookInstallStatus>
}

/** Reconcile retained homes outside the startup critical path; each may run a slow trust grant. */
export async function reconcileRetainedCodexHookHomes(args: {
  hookService: RetainedCodexHookService
  settings: AgentStatusHooksSettings
  getSettings: () => AgentStatusHooksSettings
  runtimeHomePaths: readonly string[]
}): Promise<void> {
  const { hookService, settings, getSettings } = args
  const enabled = isAgentStatusHooksEnabledForAgent(settings, 'codex')
  const isEnabled = () => isAgentStatusHooksEnabledForAgent(getSettings(), 'codex')
  const admitted = readAgentHookAdmissionPhase(settings) !== null
  for (const runtimeHomePath of args.runtimeHomePaths) {
    try {
      if (admitted && !isEnabled()) {
        return
      }
      const status = admitted
        ? await hookService.install(runtimeHomePath, true, isEnabled)
        : enabled
          ? await hookService.install(runtimeHomePath)
          : await hookService.refreshRuntimeUserHooks(runtimeHomePath)
      if (status.state === 'error') {
        console.warn('[codex-hook-service] failed to reconcile retained Codex home', status.detail)
      }
    } catch (error) {
      // A failed home repair must not prevent daemon availability.
      console.warn('[codex-hook-service] failed to reconcile retained Codex home', error)
    }
  }
}
