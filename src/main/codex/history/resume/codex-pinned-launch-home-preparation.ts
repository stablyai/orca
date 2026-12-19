import { runSyncOrAfterAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import {
  AGENT_HOOK_CONSENT_ACTIVE,
  isAgentHookInstallAllowed
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { CodexRuntimeHomeService } from '../../../codex-accounts/runtime-home-service'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { codexHookService } from '../../hooks/installation/hook-service'
import { reconcileCodexHooksForLaunch } from '../../hooks/reconciliation/codex-hook-reconcile'

// Pinned homes bypass the selected-account preparation done by pane spawn.
export function prepareCodexPinnedLaunchHome(
  deps: {
    getRuntimeHome: () => Pick<CodexRuntimeHomeService, 'prepareAccountHistoryForPinnedHome'> | null
    getSettings: () => GlobalSettings | undefined
    ensureSocketGuard: (home: string) => void
  },
  home: string,
  systemHomePath: string = getSystemCodexHomePath()
): Promise<void> {
  // A profile created by this launch has no route yet; never read it as install-by-default or as off.
  return runSyncOrAfterAgentHookBirthProof(async () => {
    const isSystemHome =
      normalizeRuntimePathForComparison(home) === normalizeRuntimePathForComparison(systemHomePath)
    if (isSystemHome) {
      if (!AGENT_HOOK_CONSENT_ACTIVE || isAgentHookInstallAllowed(deps.getSettings(), 'codex')) {
        try {
          await reconcileCodexHooksForLaunch()
        } catch (error) {
          // Hook repair must not prevent launch in the verified home.
          console.warn('[codex-hook-service] failed to prepare automatic resume home:', error)
        }
      }
      return
    }
    const settings = deps.getSettings()
    if (isAgentHookInstallAllowed(settings, 'codex')) {
      const isHooksEnabled = () => {
        const current = deps.getSettings()
        return (
          isAgentStatusHooksEnabledForAgent(current, 'codex') &&
          isAgentHookInstallAllowed(current, 'codex')
        )
      }
      try {
        await (isAgentStatusHooksEnabledForAgent(settings, 'codex')
          ? codexHookService.installForLaunchPrep(home, true, isHooksEnabled)
          : codexHookService.refreshRuntimeUserHooksForLaunchPrep(home))
      } catch (error) {
        // Hook repair must not prevent launch in the verified home.
        console.warn('[codex-hook-service] failed to prepare automatic resume home:', error)
      }
    }
    await deps.getRuntimeHome()?.prepareAccountHistoryForPinnedHome(home)
    // Hook repair may skip or fail before its config mirror applies the guard.
    deps.ensureSocketGuard(home)
  })
}
