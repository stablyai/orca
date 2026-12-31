import type { TargetAccount } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import type { NamedLaunchOptions } from '../../../codex-accounts/runtime-home/routing/named-codex-launch-home'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { agentHookHostSettings } from '../../../agent-hooks/installation/agent-hook-host-settings'
import {
  isHookStartupQuitting,
  pendingAgentHookBirthProof
} from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { readAgentHookAdmissionPhase } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { CodexHomeLaunchContext } from '../../../pty/host-env/types'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { CodexRuntimeHomeService } from '../../../codex-accounts/runtime-home-service'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { codexHookService } from '../../hooks/installation/hook-service'
import { getDefaultWslDistro } from '../../../wsl/discovery/distro-catalog'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { reconcileCodexHooksForLaunch } from '../../hooks/reconciliation/codex-hook-reconcile'
import {
  isCodexGlobalInstructionsOverrideError,
  isCodexGlobalInstructionsOverrideRequired,
  verifyCodexGlobalInstructionsOverrideForLaunch
} from './codex-global-instructions-override'
import { grantCodexSandboxReadOnManagedHome } from './codex-windows-sandbox-read-grant'
import type { CodexLaunchConfigPreparation } from '../../hooks/installation/codex-hook-launch-preparation'
import type { CodexSettingsPromotionHomes } from '../settings/config-settings-promotion'
import { syncSystemConfigIntoManagedCodexHome } from '../settings/codex-config-mirror'
import { isRemovedCodexHome } from '../../trust/project-trust/codex-project-trust-worker-client'

export function createCodexRuntimeHomeLaunchPreparation(deps: {
  getRuntimeHome: () =>
    | (Pick<CodexRuntimeHomeService, 'prepareForCodexLaunchAsync'> &
        Partial<Pick<CodexRuntimeHomeService, 'prepareNamedCodexLaunch'>>)
    | null
  getSettings: () => GlobalSettings | undefined
}) {
  const deferredHomes = new Set<string>()
  return async (
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    launchContext?: CodexHomeLaunchContext & Pick<NamedLaunchOptions, 'onVerified'>,
    targetAccount?: TargetAccount
  ): Promise<string | null> => {
    const runtimeHome = deps.getRuntimeHome()
    if (!runtimeHome) {
      throw new Error('Codex runtime home service is not initialized')
    }
    const verification: { check?: () => Promise<void> } = {}
    let mirrorHomes: CodexSettingsPromotionHomes | undefined
    let configComplete = false
    let blockedByOverrideCheck = false
    let configResult: { value: boolean } | { error: unknown } | undefined
    const configPreparation: CodexLaunchConfigPreparation = {
      pendingMirror: () => {
        return mirrorHomes && !configResult ? mirrorHomes : null
      },
      settle: (result) => {
        configResult ??= result
      },
      run: () => {
        if (!mirrorHomes) {
          return true
        }
        if (!configResult) {
          if (targetAccount || isRemovedCodexHome(mirrorHomes.runtimeHomePath)) {
            throw launchAccountFencedError()
          }
          try {
            configResult = { value: syncSystemConfigIntoManagedCodexHome(mirrorHomes) }
          } catch (error) {
            configResult = { error }
          }
        }
        if ('error' in configResult) {
          throw configResult.error
        }
        configComplete = true
        return configResult.value
      },
      complete: () => {
        configComplete = true
      }
    }
    try {
      // Propagate home failures: null selects the system account, which could launch the wrong identity (STA-4422).
      const options: NamedLaunchOptions = {
        unavailableManagedHomePath: launchContext?.unavailableManagedHomePath,
        assertHome: launchContext?.assertHome,
        reusePreparedLaunch: launchContext?.reusePreparedLaunch,
        launchesCodex: launchContext?.launchesCodex,
        deferConfigSync: launchContext?.reusePreparedLaunch
          ? undefined
          : (homes) => {
              mirrorHomes = homes
            }
      }
      let runtimeHomePath: string | null
      if (targetAccount) {
        if (target?.runtime === 'wsl' || !runtimeHome.prepareNamedCodexLaunch) {
          throw launchAccountFencedError()
        }
        options.onVerified = (check, guard) => {
          configPreparation.guard = guard
          verification.check = () => check(runtimeHomePath)
          configPreparation.check = verification.check
          launchContext?.onVerified?.(check)
        }
        runtimeHomePath = await runtimeHome.prepareNamedCodexLaunch(
          targetAccount,
          launchEnv,
          options
        )
        if (!verification.check) {
          throw launchAccountFencedError()
        }
        await verification.check()
      } else {
        runtimeHomePath = await runtimeHome.prepareForCodexLaunchAsync(target, launchEnv, options)
      }
      const verifyHostOverrideIfRequired = async (): Promise<void> => {
        if (
          target?.runtime !== 'wsl' &&
          launchContext?.launchesCodex !== false &&
          isCodexGlobalInstructionsOverrideRequired(deps.getSettings())
        ) {
          await verifyCodexGlobalInstructionsOverrideForLaunch({ managedHomePath: runtimeHomePath })
        }
      }
      if (launchContext?.reusePreparedLaunch) {
        await verifyHostOverrideIfRequired()
        configComplete = true
        return runtimeHomePath
      }
      const launchesCodex = launchContext?.launchesCodex === true
      const birthProof = target?.runtime !== 'wsl' && pendingAgentHookBirthProof()
      if (launchesCodex && birthProof) {
        await birthProof
        if (verification.check) {
          await verification.check()
        }
      }
      if (runtimeHomePath === null && target?.runtime !== 'wsl') {
        if (launchesCodex) {
          await reconcileCodexHooksForLaunch()
        }
        if (verification.check) {
          await verification.check()
        }
        await verifyHostOverrideIfRequired()
        return null
      }
      const hookTarget =
        target?.runtime === 'wsl'
          ? {
              runtime: 'wsl' as const,
              wslDistro: target.wslDistro?.trim() || getDefaultWslDistro()
            }
          : target
      const getSettings = () =>
        agentHookHostSettings(deps.getSettings(), hookTarget?.runtime === 'wsl')
      const settings = getSettings()
      const isHooksEnabled = () => isAgentStatusHooksEnabledForAgent(getSettings(), 'codex')
      const hooksEnabled = isAgentStatusHooksEnabledForAgent(settings, 'codex')
      if (birthProof && !launchesCodex && runtimeHomePath && !deferredHomes.has(runtimeHomePath)) {
        // A saved decision owns managed repair. Only legacy homes missed their hook pass.
        const home = runtimeHomePath
        deferredHomes.add(home)
        const eligible = () =>
          !isHookStartupQuitting() &&
          readAgentHookAdmissionPhase(getSettings()) === null &&
          isHooksEnabled()
        void birthProof
          .then(async () => {
            deferredHomes.delete(home)
            if (eligible()) {
              await codexHookService.prepareRuntimeHomeForLaunch(home, hookTarget, eligible, false)
            }
          })
          .catch((error) =>
            console.warn('[codex-hook-service] deferred runtime hooks failed', error)
          )
      }
      try {
        // Not a user act here: a passive restore or remount reaches this too (#35813), so a
        // stopped distro skips the install; the hook relay installs once the distro runs.
        const status = await codexHookService.prepareRuntimeHomeForLaunch(
          runtimeHomePath,
          hookTarget,
          isHooksEnabled,
          launchesCodex,
          mirrorHomes ? configPreparation : undefined,
          !hooksEnabled && (!!birthProof || readAgentHookAdmissionPhase(settings) === 'waiting')
        )
        if (status.state === 'error') {
          console.warn(
            `[codex-hook-service] failed to ${hooksEnabled ? 'refresh' : 'refresh user'} runtime hooks before launch`,
            status.detail
          )
        }
      } catch (error) {
        if (verification.check) {
          await verification.check()
        }
        if (configResult && 'error' in configResult && error === configResult.error) {
          throw error
        }
        // Malformed hooks must not prevent Codex from starting.
        console.warn(
          `[codex-hook-service] failed to ${hooksEnabled ? 'refresh' : 'refresh user'} runtime hooks before launch`,
          error
        )
      }
      if (verification.check) {
        await verification.check()
      }
      if (!configComplete) {
        if (targetAccount && runtimeHomePath && !configResult) {
          await codexHookService.prepareRuntimeHomeForLaunch(
            runtimeHomePath,
            hookTarget,
            isHooksEnabled,
            launchesCodex,
            configPreparation,
            true
          )
        }
        if (!configComplete) {
          configPreparation.run()
        }
        if (verification.check) {
          await verification.check()
        }
      }
      if (runtimeHomePath !== null && target?.runtime !== 'wsl') {
        await grantCodexSandboxReadOnManagedHome(runtimeHomePath, {
          pollForMarker: launchContext?.pollWindowsSandboxMarker !== false
        })
      }
      if (verification.check) {
        await verification.check()
      }
      await verifyHostOverrideIfRequired()
      return runtimeHomePath
    } catch (error) {
      if (isCodexGlobalInstructionsOverrideError(error)) {
        blockedByOverrideCheck = true
      }
      throw error
    } finally {
      if (!targetAccount && !configComplete && !blockedByOverrideCheck) {
        configPreparation.run()
      }
    }
  }
}
