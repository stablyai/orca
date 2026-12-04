import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { dedupeInFlightRun } from '../../../runtime/concurrency/in-flight-run-dedupe'
import { getManagedScriptPath } from '../definitions/codex-hook-definition'
import { buildCodexHookCommand as getManagedCommand } from '../definitions/codex-hook-command-form'
import { installCodexHooksExclusively } from './codex-hook-local-install'
import {
  getManagedCodexHookHome,
  readStopgapOrcaHashesAsync
} from '../../trust/hooks/codex-hook-orca-approvals'
import { refreshCodexRuntimeUserHooksExclusively } from './codex-hook-local-maintenance'
import { readCodexHookHomeStatus } from '../reconciliation/codex-hook-status'
import { finishCodexHookPass, runCodexHookPassEffectsOffMain } from './codex-hook-pass-off-main'
import {
  CODEX_ANSWER_AWAITED,
  readEveryKnownCodexHookHashesAsync,
  CODEX_HOOK_LAUNCH_WAIT_MS,
  readKnownCodexHookAnswerAsync,
  resolveCodexHookAnswerForLaunch
} from '../../trust/hooks/codex-hook-hash-lookup'
import { runExclusivelyForRuntimeAndSystemTrustConfig } from '../../trust/hooks/codex-hook-trust-queue'
import { withFileContentObservation } from '../../../filesystem/file-content-observation'
import { readCodexLaunchPreparationInputs } from './codex-launch-preparation-inputs'
import type { CodexHookAnswer } from '../../trust/hooks/codex-hook-trust-derivation'
import type { CodexSettingsPromotionHomes } from '../../configuration/settings/config-settings-promotion'

export type CodexLaunchConfigPreparation = {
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
  lane: 'install' | 'codex-launch' | 'refresh',
  runtimeHomePath: string
): string {
  return `${lane}\0${normalizeRuntimePathForComparison(runtimeHomePath)}`
}

export class CodexHookLaunchPreparation {
  private readonly launchPrepInFlight = new Map<string, Promise<AgentHookInstallStatus>>()
  private readonly completedLaunchPrep = new Map<
    string,
    { digest: string; inputs: string; status: AgentHookInstallStatus }
  >()
  clear(): void {
    this.completedLaunchPrep.clear()
  }
  /** A completed preparation that ran the config mirror still matches every file it read. */
  async isConfigPreparationCurrent(runtimeHomePath: string): Promise<boolean> {
    const keys = (['install', 'codex-launch', 'refresh'] as const).map(
      (lane) => `${launchPrepKey(lane, runtimeHomePath)}\0config`
    )
    const inputs = keys.some((key) => this.completedLaunchPrep.has(key))
      ? await readCodexLaunchPreparationInputs(runtimeHomePath)
      : null
    return (
      inputs !== null &&
      keys.some((key) => this.completedLaunchPrep.get(key)?.inputs === inputs.digest)
    )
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
    if (configPreparation && answer.kind !== 'hashes') {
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
    return runExclusivelyForRuntimeAndSystemTrustConfig(runtimeHomePath, () => {
      // Recheck in the queue so an Off that landed during hash lookup wins.
      let enabled = isHooksEnabled()
      const run = async (onComplete?: () => void): Promise<AgentHookInstallStatus> => {
        const getStatus = (homePath: string): AgentHookInstallStatus =>
          readCodexHookHomeStatus(homePath, answer)
        const refresh = (): Promise<AgentHookInstallStatus> =>
          refreshCodexRuntimeUserHooksExclusively(
            runtimeHomePath,
            getStatus,
            onComplete,
            configPreparation
          )
        if (!enabled || answer.kind === 'refused') {
          return refresh()
        }
        // Pending answers still consult the complete stopgap memo/ledger on every preparation.
        let hashes =
          answer.kind === 'hashes'
            ? answer.hashes
            : await readStopgapOrcaHashesAsync(
                getManagedCodexHookHome(runtimeHomePath),
                getManagedCommand(getManagedScriptPath())
              )
        if (answer.kind !== 'hashes') {
          // A definitive refusal, authoritative hashes, or Off may land during the async stopgap read.
          const latest = await readKnownCodexHookAnswerAsync()
          answer = latest && latest.kind !== 'pending' ? latest : answer
          enabled = isHooksEnabled()
          if (!enabled || answer.kind === 'refused') {
            return refresh()
          }
          hashes = answer.kind === 'hashes' ? answer.hashes : hashes
        }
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
        const codexHashes = await readEveryKnownCodexHookHashesAsync()
        if (isHooksEnabled()) {
          return status
        }
        return finishCodexHookPass(
          runtimeHomePath,
          await runCodexHookPassEffectsOffMain({ mode: 'strip', runtimeHomePath, codexHashes }),
          getStatus
        )
      }
      if (!reuseKey || answer.kind !== 'hashes') {
        if (reuseKey) {
          this.completedLaunchPrep.delete(reuseKey)
        }
        return run()
      }
      return this.reuseCompletedPreparation(
        reuseKey,
        runtimeHomePath,
        JSON.stringify([enabled, answer]),
        async () => {
          answer = (await readKnownCodexHookAnswerAsync()) ?? CODEX_ANSWER_AWAITED
          enabled = isHooksEnabled()
          return answer.kind === 'hashes' ? JSON.stringify([enabled, answer]) : null
        },
        run
      )
    })
  }

  // Reuse only a complete pass whose actual observations and fresh inputs still agree.
  installForLaunchPrep(
    runtimeHomePath: string,
    launchesCodex: boolean,
    isHooksEnabled: () => boolean,
    configPreparation?: CodexLaunchConfigPreparation
  ): Promise<AgentHookInstallStatus> {
    const key = launchPrepKey(launchesCodex ? 'codex-launch' : 'install', runtimeHomePath)
    return this.runLaunchPrep(key, configPreparation, () =>
      this.prepareLocalInstall(
        runtimeHomePath,
        launchesCodex,
        isHooksEnabled,
        configPreparation ? `${key}\0config` : key,
        configPreparation
      )
    )
  }

  refreshRuntimeUserHooksForLaunchPrep(
    runtimeHomePath: string,
    getStatus: (home: string) => AgentHookInstallStatus,
    configPreparation?: CodexLaunchConfigPreparation,
    isHooksEnabled?: () => boolean
  ): Promise<AgentHookInstallStatus> {
    const key = `${launchPrepKey('refresh', runtimeHomePath)}${configPreparation ? '\0config' : ''}`
    return this.runLaunchPrep(key, configPreparation, () =>
      runExclusivelyForRuntimeAndSystemTrustConfig(runtimeHomePath, async () => {
        const answer = await readKnownCodexHookAnswerAsync()
        const refresh = async (onComplete?: () => void): Promise<AgentHookInstallStatus> => {
          // Recheck inside the queue so an Off->On flip runs the enabled install with the latest answer.
          if (isHooksEnabled?.()) {
            const resolved = (await readKnownCodexHookAnswerAsync()) ?? CODEX_ANSWER_AWAITED
            const hasHashes = resolved.kind === 'hashes'
            if (configPreparation && !hasHashes) {
              configPreparation.run()
            }
            return this.prepareLocalInstall(
              runtimeHomePath,
              false,
              isHooksEnabled,
              undefined,
              hasHashes ? configPreparation : undefined,
              resolved
            )
          }
          return refreshCodexRuntimeUserHooksExclusively(
            runtimeHomePath,
            getStatus,
            onComplete,
            configPreparation
          )
        }
        if (isHooksEnabled?.() || answer?.kind !== 'hashes') {
          this.completedLaunchPrep.delete(key)
          if (configPreparation && !isHooksEnabled?.()) {
            configPreparation.run()
            return refreshCodexRuntimeUserHooksExclusively(runtimeHomePath, getStatus)
          }
          return refresh()
        }
        return this.reuseCompletedPreparation(
          key,
          runtimeHomePath,
          JSON.stringify(answer),
          async () =>
            isHooksEnabled?.() ? null : JSON.stringify(await readKnownCodexHookAnswerAsync()),
          refresh
        )
      })
    )
  }

  private async runLaunchPrep(
    key: string,
    configPreparation: CodexLaunchConfigPreparation | undefined,
    run: () => Promise<AgentHookInstallStatus>
  ): Promise<AgentHookInstallStatus> {
    const status = await (configPreparation
      ? run()
      : dedupeInFlightRun(this.launchPrepInFlight, key, run))
    configPreparation?.complete()
    return status
  }

  private async reuseCompletedPreparation(
    key: string,
    homePath: string,
    context: string,
    readContext: () => Promise<string | null>,
    run: (onComplete?: () => void) => Promise<AgentHookInstallStatus>
  ): Promise<AgentHookInstallStatus> {
    const before = await readCodexLaunchPreparationInputs(homePath)
    if ((await readContext()) !== context) {
      this.completedLaunchPrep.delete(key)
      return run()
    }
    const digest = before ? `${context}\0${before.digest}` : null
    const previous = this.completedLaunchPrep.get(key)
    if (digest !== null && previous?.digest === digest) {
      return { ...previous.status }
    }
    this.completedLaunchPrep.delete(key)
    if (!before) {
      return run()
    }
    let complete = false
    const result = await withFileContentObservation(
      before.files,
      before.paths,
      async (isStillValid) => {
        const status = await run(() => {
          complete = true
        })
        // This read also validates the last exact publications against the observation scope.
        const stable =
          complete &&
          isStillValid() &&
          (await readCodexLaunchPreparationInputs(homePath, isStillValid))?.digest ===
            before.digest &&
          (await readContext()) === context
        return { status, stable }
      }
    )
    if (complete && result.matches && result.value.stable && digest !== null) {
      this.completedLaunchPrep.set(key, {
        digest,
        inputs: before.digest,
        status: { ...result.value.status }
      })
      if (this.completedLaunchPrep.size > 32) {
        this.completedLaunchPrep.delete(this.completedLaunchPrep.keys().next().value!)
      }
    }
    return result.value.status
  }
}
