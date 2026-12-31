import { pendingAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { readAgentHookAdmissionPhase } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { CodexRuntimeHomeService } from '../../../codex-accounts/runtime-home-service'
import {
  isCodexGlobalInstructionsOverrideRequired,
  syncAndVerifyCodexGlobalInstructionsOverrideForLaunch
} from '../../configuration/homes/codex-global-instructions-override'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { syncSystemConfigIntoManagedCodexHome } from '../../configuration/settings/codex-config-mirror'
import type { CodexSettingsPromotionHomes } from '../../configuration/settings/config-settings-promotion'
import type { CodexLaunchConfigPreparation } from '../../hooks/installation/codex-hook-launch-preparation'
import { codexHookService } from '../../hooks/installation/hook-service'
import { reconcileCodexHooksForLaunch } from '../../hooks/reconciliation/codex-hook-reconcile'

/** One settings copy: later runs return its first result or rethrow its error. */
function createCodexConfigMirrorOnce(
  homes: CodexSettingsPromotionHomes
): CodexLaunchConfigPreparation {
  let result: { value: boolean } | { error: unknown } | undefined
  return {
    pendingMirror: () => (result ? null : homes),
    settle: (settled) => (result ??= settled),
    run: () => {
      if (!result) {
        try {
          result = { value: syncSystemConfigIntoManagedCodexHome(homes) }
        } catch (error) {
          result = { error }
        }
      }
      if ('error' in result) {
        throw result.error
      }
      return result.value
    },
    complete: () => {}
  }
}

type PinnedHomeDeps = {
  getRuntimeHome: () => Pick<CodexRuntimeHomeService, 'prepareAccountHistoryForPinnedHome'> | null
  getSettings: () => GlobalSettings | undefined
  ensureSocketGuard: (home: string) => void
}

// Pinned homes bypass the selected-account preparation done by pane spawn.
export async function prepareCodexPinnedLaunchHome(
  deps: PinnedHomeDeps,
  home: string,
  systemHomePath: string = getSystemCodexHomePath()
): Promise<void> {
  const birthProof = pendingAgentHookBirthProof()
  if (birthProof) {
    await birthProof
  }
  const isSystemHome =
    normalizeRuntimePathForComparison(home) === normalizeRuntimePathForComparison(systemHomePath)
  const isDefaultSystemHome =
    normalizeRuntimePathForComparison(systemHomePath) ===
    normalizeRuntimePathForComparison(getSystemCodexHomePath())
  // Match normal launches by resolving custom CODEX_HOME overrides for managed homes.
  await syncAndVerifyCodexGlobalInstructionsOverrideForLaunch({
    managedHomePath: isSystemHome ? null : home,
    ...(isSystemHome || !isDefaultSystemHome ? { systemHomePath } : {}),
    requireCurrent: isCodexGlobalInstructionsOverrideRequired(deps.getSettings())
  })
  const isHooksEnabled = () => isAgentStatusHooksEnabledForAgent(deps.getSettings(), 'codex')
  const settings = deps.getSettings()
  const enabled = isAgentStatusHooksEnabledForAgent(settings, 'codex')
  try {
    if (isSystemHome) {
      await reconcileCodexHooksForLaunch()
    } else if (enabled) {
      await codexHookService.installForLaunchPrep(home, true, isHooksEnabled)
    } else {
      await codexHookService.prepareRuntimeHomeForLaunch(
        home,
        undefined,
        isHooksEnabled,
        true,
        createCodexConfigMirrorOnce({ runtimeHomePath: home, systemHomePath }),
        readAgentHookAdmissionPhase(settings) === 'waiting'
      )
    }
  } catch (error) {
    console.warn('[codex-hook-service] failed to prepare automatic resume home:', error)
  }
  if (!isSystemHome) {
    await deps.getRuntimeHome()?.prepareAccountHistoryForPinnedHome(home)
    deps.ensureSocketGuard(home)
  }
}
