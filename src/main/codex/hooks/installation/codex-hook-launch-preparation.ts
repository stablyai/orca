import { isAgentHookInstallFailure } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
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
import {
  finishCodexHookPass,
  isNonHookCodexStatus,
  runCodexHookPassEffectsOffMain
} from './codex-hook-pass-off-main'
import {
  CODEX_ANSWER_AWAITED,
  readEveryKnownCodexHookHashesAsync,
  CODEX_HOOK_LAUNCH_WAIT_MS,
  readKnownCodexHookAnswer,
  resolveCodexHookAnswerForLaunch
} from '../../trust/hooks/codex-hook-hash-lookup'
import { runExclusivelyForRuntimeAndSystemTrustConfig } from '../../trust/hooks/codex-hook-trust-queue'
import { CodexLaunchPreparationCache } from './codex-launch-preparation-cache'
import type { CodexHookAnswer } from '../../trust/hooks/codex-hook-trust-derivation'
import { reportAgentHookFailure } from '../../../agent-hooks/installation/agent-hook-failure-sink'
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

// Separate hooks-on/off and Codex/terminal runs: their trust outcomes and wait budgets differ.
function launchPrepKey(
  lane: 'install' | 'codex-launch' | 'refresh' | 'mirror',
  runtimeHomePath: string
): string {
  return `${lane}\0${normalizeRuntimePathForComparison(runtimeHomePath)}`
}

function skippedLaunchHooks(): AgentHookInstallStatus {
  return {
    agent: 'codex',
    state: 'skipped',
    configPath: '',
    managedHooksPresent: false,
    detail: null
  }
}

export class CodexHookLaunchPreparation {
  private readonly launchPrepInFlight = new Map<string, Promise<AgentHookInstallStatus>>()
  private readonly completedLaunchPrep = new CodexLaunchPreparationCache()
  clear(): void {
    this.completedLaunchPrep.clear()
  }
  /** A completed preparation that ran the config mirror still matches every file it read. */
  isConfigPreparationCurrent(runtimeHomePath: string): Promise<boolean> {
    const keys = (['install', 'codex-launch', 'refresh'] as const).map(
      (lane) => `${launchPrepKey(lane, runtimeHomePath)}\0config`
    )
    const mirrorKey = launchPrepKey('mirror', runtimeHomePath)
    return this.completedLaunchPrep.matches(runtimeHomePath, keys, mirrorKey)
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
          if (
            !(answer.kind === 'pending' && answer.codexMissing) &&
            isAgentHookInstallFailure(status) &&
            !isNonHookCodexStatus(status)
          ) {
            reportAgentHookFailure('setup', 'codex', status)
          }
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
    const homePath = runtimeHomePath
    const key = launchPrepKey(launchesCodex ? 'codex-launch' : 'install', homePath)
    const run = (): Promise<AgentHookInstallStatus> =>
      this.prepareLocalInstall(
        homePath,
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
      const result = await runExclusivelyForRuntimeAndSystemTrustConfig(home, () =>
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
            return skippedLaunchHooks()
          }
        )
      )
      config.complete()
      return result
    }
    return skippedLaunchHooks()
  }

  async refreshRuntimeUserHooksForLaunchPrep(
    runtimeHomePath: string,
    getStatus: (home: string) => AgentHookInstallStatus,
    configPreparation?: CodexLaunchConfigPreparation
  ): Promise<AgentHookInstallStatus> {
    const homePath = runtimeHomePath
    const key = `${launchPrepKey('refresh', homePath)}${configPreparation ? '\0config' : ''}`
    if (
      configPreparation &&
      !configPreparation.check &&
      readKnownCodexHookAnswer()?.kind !== 'hashes'
    ) {
      this.completedLaunchPrep.delete(key)
      configPreparation.run()
      const status = await this.refreshRuntimeUserHooksForLaunchPrep(homePath, getStatus)
      configPreparation.complete()
      return status
    }
    const run = (): Promise<AgentHookInstallStatus> =>
      runExclusivelyForRuntimeAndSystemTrustConfig(homePath, async () => {
        if (configPreparation?.check) {
          await configPreparation.check()
        }
        const refresh = (onComplete?: () => void): Promise<AgentHookInstallStatus> =>
          refreshCodexRuntimeUserHooksExclusively(
            homePath,
            getStatus,
            onComplete,
            configPreparation
          )
        const answer = readKnownCodexHookAnswer()
        if (answer?.kind !== 'hashes') {
          this.completedLaunchPrep.delete(key)
          return refresh()
        }
        const answerKey = JSON.stringify(answer)
        return this.completedLaunchPrep.reuse(
          key,
          homePath,
          answerKey,
          () => JSON.stringify(readKnownCodexHookAnswer()),
          refresh
        )
      })
    const status = await (configPreparation
      ? run()
      : dedupeInFlightRun(this.launchPrepInFlight, key, run))
    configPreparation?.complete()
    return status
  }
}
