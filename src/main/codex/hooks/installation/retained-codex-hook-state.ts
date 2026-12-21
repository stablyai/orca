import {
  isAgentHookWriteAllowed,
  readAgentHookAdmissionPhase,
  type AgentHookWriteSettings
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'

type RetainedCodexHookService = {
  install: (
    runtimeHomePath: string,
    launchesCodex?: boolean,
    isHooksEnabled?: () => boolean,
    isWriteAllowed?: () => boolean
  ) => AgentHookInstallStatus | Promise<AgentHookInstallStatus>
  refreshRuntimeUserHooks: (
    runtimeHomePath: string
  ) => AgentHookInstallStatus | Promise<AgentHookInstallStatus>
}

/** Reconcile retained homes outside the startup critical path; each may run a slow trust grant. */
export async function reconcileRetainedCodexHookHomes(args: {
  hookService: RetainedCodexHookService
  settings: AgentHookWriteSettings
  getSettings: () => AgentHookWriteSettings
  runtimeHomePaths: readonly string[]
}): Promise<void> {
  const { hookService, settings, getSettings } = args
  const enabled = isAgentStatusHooksEnabledForAgent(settings, 'codex')
  const isEnabled = () => isAgentStatusHooksEnabledForAgent(getSettings(), 'codex')
  const allowed = () => isAgentHookWriteAllowed(getSettings(), 'codex')
  const reconcile =
    readAgentHookAdmissionPhase(settings) === null
      ? (home: string) =>
          enabled ? hookService.install(home) : hookService.refreshRuntimeUserHooks(home)
      : (home: string) => (allowed() ? hookService.install(home, true, isEnabled, allowed) : null)
  for (const runtimeHomePath of args.runtimeHomePaths) {
    try {
      const status = await reconcile(runtimeHomePath)
      if (status?.state === 'error') {
        console.warn('[codex-hook-service] failed to reconcile retained Codex home', status.detail)
      }
    } catch (error) {
      // A failed home repair must not prevent daemon availability.
      console.warn('[codex-hook-service] failed to reconcile retained Codex home', error)
    }
  }
}
