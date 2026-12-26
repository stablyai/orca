import type { NamedCodexHomeGuard } from '../../trust/project-trust/codex-project-trust-worker-protocol'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { dedupeInFlightRun } from '../../../runtime/concurrency/in-flight-run-dedupe'
import { getManagedScriptPath } from '../definitions/codex-hook-definition'
import { buildCodexHookCommand as getManagedCommand } from '../definitions/codex-hook-command-form'
import { installCodexHooksExclusively } from './codex-hook-local-install'
import {
  getManagedCodexHookHome,
  readStopgapOrcaHashes
} from '../../trust/hooks/codex-hook-orca-approvals'
import { refreshCodexRuntimeUserHooksExclusively } from './codex-hook-local-maintenance'
import { readCodexHookHomeStatus } from '../reconciliation/codex-hook-status'
import { finishCodexHookPass, runCodexHookPassEffectsOffMain } from './codex-hook-pass-off-main'
import {
  CODEX_ANSWER_AWAITED,
  readEveryKnownCodexHookHashesAsync,
  CODEX_HOOK_LAUNCH_WAIT_MS,
  readKnownCodexHookAnswer,
  resolveCodexHookAnswerForLaunch
} from '../../trust/hooks/codex-hook-hash-lookup'
import { runExclusivelyForRuntimeAndSystemTrustConfig } from '../../trust/hooks/codex-hook-trust-queue'
import { errorStatus } from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { syncSystemConfigIntoManagedCodexHome } from '../../configuration/settings/codex-config-mirror'
import { CodexLaunchPreparationCache } from './codex-launch-preparation-cache'
import type { CodexHookAnswer } from '../../trust/hooks/codex-hook-trust-derivation'
import type { CodexSettingsPromotionHomes } from '../../configuration/settings/config-settings-promotion'

export type CodexLaunchConfigPreparation = {
  check?: () => Promise<void>
  guard?: NamedCodexHomeGuard
  /** Mirrors now, once; later calls return the first result or rethrow its error. */
  run: () => boolean
  complete: () => void
  /** The owed mirror as data for the Codex trust worker, or null once it has run. */
  pendingMirror: () => CodexSettingsPromotionHomes | null
  /** Records the worker's mirror result as if `run` had produced it. */
  settle: (result: { value: boolean } | { error: Error }) => void
}

/** One settings copy: later runs return its first result or rethrow its error. */
export function createCodexConfigMirrorOnce(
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

// Separate hooks-on/off and Codex/terminal runs: their trust outcomes and wait budgets differ.
function launchPrepKey(
  lane: 'install' | 'codex-launch' | 'refresh' | 'mirror',
  runtimeHomePath: string
): string {
  return `${lane}\0${normalizeRuntimePathForComparison(runtimeHomePath)}`
}

const SKIPPED_LAUNCH_HOOKS: AgentHookInstallStatus = {
  agent: 'codex',
  state: 'skipped',
  configPath: '',
  managedHooksPresent: false,
  detail: null
}

export class CodexHookLaunchPreparation {
  private readonly launchPrepInFlight = new Map<string, Promise<AgentHookInstallStatus>>()
  private readonly completedLaunchPrep = new CodexLaunchPreparationCache()
  clear(): void {
    this.completedLaunchPrep.clear()
  }
  /** A completed preparation that ran the config mirror still matches every file it read. */
  isConfigPreparationCurrent(runtimeHomePath: string): Promise<boolean> {
    return this.completedLaunchPrep.matches(runtimeHomePath, [
      [launchPrepKey('mirror', runtimeHomePath), 'mirror'],
      [launchPrepKey('refresh', runtimeHomePath), 'refresh'],
      [`${launchPrepKey('install', runtimeHomePath)}\0config`, 'install'],
      [`${launchPrepKey('codex-launch', runtimeHomePath)}\0config`, 'install']
    ])
  }
  install(
    runtimeHomePath: string,
    launchesCodex: boolean,
    isHooksEnabled: () => boolean
  ): Promise<AgentHookInstallStatus> {
    this.clear()
    return this.prepareLocalInstall(runtimeHomePath, launchesCodex, isHooksEnabled)
  }
  private async prepareLocalInstall(
    runtimeHomePath: string,
    launchesCodex: boolean,
    isHooksEnabled: () => boolean,
    reuseKey?: string,
    configPreparation?: CodexLaunchConfigPreparation,
    resolvedAnswer?: CodexHookAnswer
  ): Promise<AgentHookInstallStatus> {
    let answer =
      resolvedAnswer ??
      (await resolveCodexHookAnswerForLaunch(launchesCodex ? CODEX_HOOK_LAUNCH_WAIT_MS : 0)) ??
      CODEX_ANSWER_AWAITED
    if (configPreparation && !configPreparation.check && answer.kind !== 'hashes') {
      if (reuseKey) {
        this.completedLaunchPrep.delete(reuseKey)
      }
      configPreparation.run()
      return dedupeInFlightRun(
        this.launchPrepInFlight,
        launchPrepKey(launchesCodex ? 'codex-launch' : 'install', runtimeHomePath),
        () =>
          this.prepareLocalInstall(
            runtimeHomePath,
            launchesCodex,
            isHooksEnabled,
            undefined,
            undefined,
            answer
          )
      )
    }
    return runExclusivelyForRuntimeAndSystemTrustConfig(runtimeHomePath, async () => {
      if (configPreparation?.check) {
        await configPreparation.check()
      }
      // Recheck in the queue so an Off that landed during hash lookup wins.
      let enabled = isHooksEnabled()
      const run = async (onComplete?: () => void): Promise<AgentHookInstallStatus> => {
        const getStatus = (homePath: string): AgentHookInstallStatus =>
          readCodexHookHomeStatus(homePath, answer)
        if (!enabled || answer.kind === 'refused') {
          return refreshCodexRuntimeUserHooksExclusively(
            runtimeHomePath,
            getStatus,
            onComplete,
            configPreparation
          )
        }
        // Pending answers still consult the complete stopgap memo/ledger on every preparation.
        const hashes =
          answer.kind === 'hashes'
            ? answer.hashes
            : readStopgapOrcaHashes(
                getManagedCodexHookHome(runtimeHomePath),
                getManagedCommand(getManagedScriptPath())
              )
        const status = await installCodexHooksExclusively(
          runtimeHomePath,
          hashes,
          getStatus,
          onComplete,
          configPreparation
        )
        if (isHooksEnabled()) {
          return status
        }
        // Why: Off landed while the worker installed; take this home's hooks back out before launch.
        return finishCodexHookPass(
          runtimeHomePath,
          await runCodexHookPassEffectsOffMain(
            {
              mode: 'strip',
              runtimeHomePath,
              codexHashes: await readEveryKnownCodexHookHashesAsync()
            },
            configPreparation?.check ? configPreparation : undefined
          ),
          getStatus
        )
      }
      if (!reuseKey) {
        return run()
      }
      if (answer.kind !== 'hashes') {
        this.completedLaunchPrep.delete(reuseKey)
        return run()
      }
      return this.completedLaunchPrep.reuse(
        reuseKey,
        runtimeHomePath,
        JSON.stringify([enabled, answer]),
        () => {
          enabled = isHooksEnabled()
          answer = readKnownCodexHookAnswer() ?? CODEX_ANSWER_AWAITED
          return answer.kind === 'hashes' ? JSON.stringify([enabled, answer]) : null
        },
        run
      )
    })
  }

  // Reuse only a complete pass whose actual observations and fresh inputs still agree.
  async installForLaunchPrep(
    runtimeHomePath: string,
    launchesCodex: boolean,
    isHooksEnabled: () => boolean,
    configPreparation?: CodexLaunchConfigPreparation
  ): Promise<AgentHookInstallStatus> {
    const home = runtimeHomePath
    const key = launchPrepKey(launchesCodex ? 'codex-launch' : 'install', home)
    const run = () =>
      this.prepareLocalInstall(
        home,
        launchesCodex,
        isHooksEnabled,
        configPreparation ? `${key}\0config` : key,
        configPreparation
      )
    const status = await (configPreparation
      ? run()
      : dedupeInFlightRun(this.launchPrepInFlight, key, run))
    configPreparation?.complete()
    return status
  }

  async mirrorConfigForLaunchPrep(
    config?: CodexLaunchConfigPreparation
  ): Promise<AgentHookInstallStatus> {
    const home = config?.pendingMirror()?.runtimeHomePath
    if (config && home) {
      await runExclusivelyForRuntimeAndSystemTrustConfig(home, () =>
        this.completedLaunchPrep.reuse(
          launchPrepKey('mirror', home),
          home,
          'mirror',
          () => 'mirror',
          async (done) => {
            const effects = await runCodexHookPassEffectsOffMain(
              { mode: 'mirror', runtimeHomePath: home },
              config
            )
            if (effects.kind === 'written' && config.run()) {
              done?.()
            }
            return { ...SKIPPED_LAUNCH_HOOKS }
          },
          'mirror'
        )
      )
    }
    config?.complete()
    return { ...SKIPPED_LAUNCH_HOOKS }
  }

  async refreshRuntimeUserHooksForLaunchPrep(
    runtimeHomePath: string,
    getStatus: (home: string) => AgentHookInstallStatus,
    configPreparation?: CodexLaunchConfigPreparation
  ): Promise<AgentHookInstallStatus> {
    const key = launchPrepKey('refresh', runtimeHomePath)
    const mirrorKey = launchPrepKey('mirror', runtimeHomePath)
    const runPass = (config: CodexLaunchConfigPreparation, onStart?: () => void) =>
      runExclusivelyForRuntimeAndSystemTrustConfig(runtimeHomePath, async () => {
        onStart?.()
        await config.check?.()
        return this.completedLaunchPrep.reuseRefresh(
          key,
          mirrorKey,
          runtimeHomePath,
          ({ mirrorCurrent, onComplete, onMirrorComplete }) => {
            if (mirrorCurrent) {
              config.settle({ value: true })
            }
            return refreshCodexRuntimeUserHooksExclusively(
              runtimeHomePath,
              getStatus,
              onComplete,
              config,
              { skipConfigMirror: mirrorCurrent, onConfigComplete: onMirrorComplete }
            )
          }
        )
      })
    if (configPreparation?.check) {
      const status = await runPass(configPreparation)
      configPreparation.complete()
      return status
    }
    try {
      const homes = configPreparation?.pendingMirror() ?? {
        runtimeHomePath,
        systemHomePath: getSystemCodexHomePath()
      }
      const status = await dedupeInFlightRun(this.launchPrepInFlight, key, async () => {
        const config = createCodexConfigMirrorOnce(homes)
        try {
          // Later starts may have newer settings, so they wait for the next pass.
          return await runPass(config, () => this.launchPrepInFlight.delete(key))
        } catch (error) {
          config.run()
          return errorStatus('codex', error)
        }
      })
      configPreparation?.complete()
      return status
    } catch (error) {
      // Only the settings copy rejects; every start that shared it reports that failure.
      configPreparation?.settle({
        error: error instanceof Error ? error : new Error(String(error))
      })
      throw error
    }
  }
}
