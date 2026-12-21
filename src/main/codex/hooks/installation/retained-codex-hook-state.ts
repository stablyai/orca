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
  hooksEnabled?: boolean
  isHooksEnabled?: () => boolean
  isWriteAllowed?: () => boolean
  runtimeHomePaths: readonly string[]
}): Promise<void> {
  const checkHooksEnabled = args.isHooksEnabled ?? (() => args.hooksEnabled !== false)
  const checkWriteAllowed = args.isWriteAllowed ?? (() => true)
  for (const runtimeHomePath of args.runtimeHomePaths) {
    if (!checkWriteAllowed()) {
      continue
    }
    try {
      const status = checkHooksEnabled()
        ? await args.hookService.install(
            runtimeHomePath,
            true,
            checkHooksEnabled,
            checkWriteAllowed
          )
        : await args.hookService.refreshRuntimeUserHooks(runtimeHomePath)
      if (status.state === 'error') {
        console.warn('[codex-hook-service] failed to reconcile retained Codex home', status.detail)
      }
    } catch (error) {
      // A failed home repair must not prevent daemon availability.
      console.warn('[codex-hook-service] failed to reconcile retained Codex home', error)
    }
  }
}
