import { pendingAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { readAgentHookAdmissionPhase } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { CodexRuntimeHomeService } from '../../../codex-accounts/runtime-home-service'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { assertCodexLaunchSource } from '../../configuration/settings/config-settings-baseline'
import { syncSystemConfigIntoManagedCodexHome } from '../../configuration/settings/codex-config-mirror'
import { codexHookService } from '../../hooks/installation/hook-service'
import { reconcileCodexHooksForLaunch } from '../../hooks/reconciliation/codex-hook-reconcile'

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
  const isHooksEnabled = () => isAgentStatusHooksEnabledForAgent(deps.getSettings(), 'codex')
  const settings = deps.getSettings()
  const enabled = isAgentStatusHooksEnabledForAgent(settings, 'codex')
  try {
    if (isSystemHome) {
      await reconcileCodexHooksForLaunch()
    } else if (enabled) {
      await codexHookService.installForLaunchPrep(home, true, isHooksEnabled)
    } else if (readAgentHookAdmissionPhase(settings) === null) {
      await codexHookService.refreshRuntimeUserHooksForLaunchPrep(home)
    } else {
      const homes = { runtimeHomePath: home, systemHomePath }
      let mirrored: boolean | undefined
      await codexHookService.prepareRuntimeHomeForLaunch(
        home,
        undefined,
        isHooksEnabled,
        true,
        {
          pendingMirror: () => (mirrored === undefined ? homes : null),
          settle(result) {
            if ('error' in result) {
              throw result.error
            }
            mirrored = result.value
          },
          run: () => (mirrored ??= syncSystemConfigIntoManagedCodexHome(homes)),
          complete: () => {}
        },
        true
      )
    }
  } catch (error) {
    console.warn('[codex-hook-service] failed to prepare automatic resume home:', error)
  }
  if (!isSystemHome) {
    await assertCodexLaunchSource({ runtimeHomePath: home, systemHomePath })
    await deps.getRuntimeHome()?.prepareAccountHistoryForPinnedHome(home)
    deps.ensureSocketGuard(home)
  }
}
