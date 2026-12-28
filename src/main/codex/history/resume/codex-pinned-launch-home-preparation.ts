import { pendingAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { readAgentHookAdmissionPhase } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  normalizeRuntimePathForComparison,
  normalizeRuntimePathForLocalPlatform
} from '../../../../shared/file-access/cross-platform-path'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { CodexRuntimeHomeService } from '../../../codex-accounts/runtime-home-service'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { syncSystemConfigIntoManagedCodexHome } from '../../configuration/settings/codex-config-mirror'
import type { CodexSettingsPromotionHomes } from '../../configuration/settings/config-settings-promotion'
import type { CodexLaunchConfigPreparation } from '../../hooks/installation/codex-hook-launch-preparation'
import { codexHookService } from '../../hooks/installation/hook-service'
import {
  reconcileCodexHooksForLaunch,
  resolveCodexHookAccountHomes
} from '../../hooks/reconciliation/codex-hook-reconcile'
import { reconcileCodexAccountHomeHook } from '../../hooks/reconciliation/codex-account-home-hook'

// Forks intentionally have no resume session. A shell pin can select a trusted home, never supply a write path.
export async function preparePinnedCodexTerminalHooks(
  pin: string | null,
  isEnabled: () => boolean
): Promise<void> {
  if (!isEnabled()) {
    return
  }
  try {
    const key = pin && normalizeRuntimePathForLocalPlatform(pin, process.platform)
    const matches = (home: string) =>
      normalizeRuntimePathForLocalPlatform(home, process.platform) === key
    if (pin === null || matches(getSystemCodexHomePath())) {
      await reconcileCodexHooksForLaunch()
      return
    }
    const homes = await resolveCodexHookAccountHomes()
    if (!isEnabled()) {
      return
    }
    const inPlace = homes?.inPlace?.find(matches)
    if (inPlace) {
      await reconcileCodexAccountHomeHook(inPlace, isEnabled, true)
      return
    }
    const home = [resolveOrcaManagedCodexHomePath(), ...(homes?.mirrored ?? [])].find(matches)
    if (home) {
      await codexHookService.installForLaunchPrep(home, true, isEnabled)
    }
  } catch (error) {
    console.warn('[codex-hook-service] failed to prepare pinned terminal hooks:', error)
  }
}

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
  systemHomePath: string = getSystemCodexHomePath(),
  prepareStatusHooks = false
): Promise<void> {
  const birthProof = pendingAgentHookBirthProof()
  if (birthProof) {
    await birthProof
  }
  const isSystemHome =
    normalizeRuntimePathForComparison(home) === normalizeRuntimePathForComparison(systemHomePath)
  const isHooksEnabled = () => isAgentStatusHooksEnabledForAgent(deps.getSettings(), 'codex')
  const settings = deps.getSettings()
  const enabled = isAgentStatusHooksEnabledForAgent(settings, 'codex')
  try {
    if (isSystemHome) {
      if (prepareStatusHooks) {
        await reconcileCodexHooksForLaunch()
      }
    } else if (enabled && prepareStatusHooks) {
      await codexHookService.installForLaunchPrep(home, true, isHooksEnabled)
    } else {
      await codexHookService.prepareRuntimeHomeForLaunch(
        home,
        undefined,
        isHooksEnabled,
        prepareStatusHooks,
        createCodexConfigMirrorOnce({ runtimeHomePath: home, systemHomePath }),
        readAgentHookAdmissionPhase(settings) === 'waiting'
          ? true
          : prepareStatusHooks
            ? false
            : 'user-hooks'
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
