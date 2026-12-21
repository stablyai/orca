import { runSyncOrAfterAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { isAgentHookWriteAllowed } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { CodexRuntimeHomeService } from '../../../codex-accounts/runtime-home-service'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { codexHookService } from '../../hooks/installation/hook-service'
import { reconcileCodexHooksForLaunch } from '../../hooks/reconciliation/codex-hook-reconcile'

type PinnedHomeDeps = {
  getRuntimeHome: () => Pick<CodexRuntimeHomeService, 'prepareAccountHistoryForPinnedHome'> | null
  getSettings: () => GlobalSettings | undefined
  ensureSocketGuard: (home: string) => void
}

// Pinned homes bypass the selected-account preparation done by pane spawn.
export function prepareCodexPinnedLaunchHome(
  deps: PinnedHomeDeps,
  home: string,
  systemHomePath: string = getSystemCodexHomePath()
): Promise<void> {
  return runSyncOrAfterAgentHookBirthProof(async () => {
    const isSystemHome =
      normalizeRuntimePathForComparison(home) === normalizeRuntimePathForComparison(systemHomePath)
    const canInstall = (s = deps.getSettings()) =>
      isAgentStatusHooksEnabledForAgent(s, 'codex') && isAgentHookWriteAllowed(s, 'codex')
    const settings = deps.getSettings()
    if (isAgentHookWriteAllowed(settings, 'codex')) {
      const work = isSystemHome
        ? reconcileCodexHooksForLaunch()
        : canInstall(settings)
          ? codexHookService.installForLaunchPrep(home, true, canInstall)
          : codexHookService.refreshRuntimeUserHooksForLaunchPrep(home)
      await work.catch((error: unknown) =>
        console.warn('[codex-hook-service] failed to prepare automatic resume home:', error)
      )
    }
    if (!isSystemHome) {
      await deps.getRuntimeHome()?.prepareAccountHistoryForPinnedHome(home)
      deps.ensureSocketGuard(home)
    }
  })
}
