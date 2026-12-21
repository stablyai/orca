import { runSyncOrAfterAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import {
  isAgentHookWriteAllowed,
  readAgentHookAdmissionPhase
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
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
    const isHooksEnabled = () => isAgentStatusHooksEnabledForAgent(deps.getSettings(), 'codex')
    const isWriteAllowed =
      readAgentHookAdmissionPhase(deps.getSettings()) === null
        ? undefined
        : () => isAgentHookWriteAllowed(deps.getSettings(), 'codex')
    if (!isWriteAllowed || isWriteAllowed()) {
      const work = isSystemHome
        ? reconcileCodexHooksForLaunch()
        : isHooksEnabled()
          ? codexHookService.installForLaunchPrep(
              home,
              true,
              isHooksEnabled,
              undefined,
              isWriteAllowed
            )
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
