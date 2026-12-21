import type { AgentHookInstallStatus as HookStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { dedupeInFlightRun } from '../../../runtime/concurrency/in-flight-run-dedupe'
import { getManagedScriptPath } from '../definitions/codex-hook-definition'
import { buildCodexHookCommand as getManagedCommand } from '../definitions/codex-hook-command-form'
import { withCodexLegacyWritePermission } from '../reconciliation/codex-hook-legacy-cleanup'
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
  readEveryKnownCodexHookHashes,
  CODEX_HOOK_LAUNCH_WAIT_MS,
  readKnownCodexHookAnswer,
  resolveCodexHookAnswerForLaunch
} from '../../trust/hooks/codex-hook-hash-lookup'
import { runExclusivelyForRuntimeAndSystemTrustConfig } from '../../trust/hooks/codex-hook-trust-queue'
import { withFileContentObservation } from '../../../filesystem/file-content-observation'
import { readCodexLaunchPreparationInputs as readInputs } from './codex-launch-preparation-inputs'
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
  lane: 'install' | 'codex-launch' | 'refresh' | 'mirror',
  runtimeHomePath: string
): string {
  return `${lane}\0${normalizeRuntimePathForComparison(runtimeHomePath)}`
}

type LocalInstallRequest = {
  home: string
  launchesCodex: boolean
  isHooksEnabled: () => boolean
  isWriteAllowed?: () => boolean
  reuseKey?: string
  config?: CodexLaunchConfigPreparation
  answer?: CodexHookAnswer
}

function skippedLaunchHooks(): HookStatus {
  return {
    agent: 'codex',
    state: 'skipped',
    configPath: '',
    managedHooksPresent: false,
    detail: null
  }
}

export class CodexHookLaunchPreparation {
  private readonly launchPrepInFlight = new Map<string, Promise<HookStatus>>()
  private readonly completedLaunchPrep = new Map<
    string,
    { digest: string; inputs: string; status: HookStatus }
  >()
  clear(): void {
    this.completedLaunchPrep.clear()
  }
  /** A completed preparation that ran the config mirror still matches every file it read. */
  async isConfigPreparationCurrent(home: string): Promise<boolean> {
    const mirrorKey = launchPrepKey('mirror', home)
    if (this.completedLaunchPrep.has(mirrorKey)) {
      const inputs = await readInputs(home, undefined, true)
      if (inputs && inputs.digest === this.completedLaunchPrep.get(mirrorKey)?.inputs) {
        return true
      }
    }
    const keys = (['install', 'codex-launch', 'refresh'] as const).map(
      (lane) => `${launchPrepKey(lane, home)}\0config`
    )
    if (!keys.some((key) => this.completedLaunchPrep.has(key))) {
      return false
    }
    const inputs = await readInputs(home)
    return (
      inputs !== null && keys.some((k) => this.completedLaunchPrep.get(k)?.inputs === inputs.digest)
    )
  }
  install(
    home: string,
    launchesCodex: boolean,
    isHooksEnabled: () => boolean,
    isWriteAllowed?: () => boolean
  ): Promise<HookStatus> {
    this.clear()
    return this.prepareLocalInstall({ home, launchesCodex, isHooksEnabled, isWriteAllowed })
  }
  private async prepareLocalInstall(req: LocalInstallRequest): Promise<HookStatus> {
    const { home, launchesCodex, isHooksEnabled, isWriteAllowed, reuseKey, config } = req
    let answer =
      req.answer ??
      (await resolveCodexHookAnswerForLaunch(launchesCodex ? CODEX_HOOK_LAUNCH_WAIT_MS : 0)) ??
      CODEX_ANSWER_AWAITED
    if (isWriteAllowed && !isWriteAllowed()) {
      return this.mirrorConfigForLaunchPrep(config)
    }
    if (config && answer.kind !== 'hashes') {
      if (reuseKey) {
        this.completedLaunchPrep.delete(reuseKey)
      }
      config.run()
      const lane = launchesCodex ? 'codex-launch' : 'install'
      return dedupeInFlightRun(this.launchPrepInFlight, launchPrepKey(lane, home), () =>
        this.prepareLocalInstall({ home, launchesCodex, isHooksEnabled, isWriteAllowed, answer })
      )
    }
    const prepare = (): Promise<HookStatus> => {
      // Recheck in the queue so an Off or mode veto that landed during hash lookup wins.
      let enabled = isHooksEnabled()
      let allowed = isWriteAllowed?.() ?? true
      const run = async (done?: () => void): Promise<HookStatus> => {
        const getStatus = (h: string): HookStatus => readCodexHookHomeStatus(h, answer)
        if (!allowed) {
          return this.mirrorConfigForLaunchPrep(config)
        }
        if (!enabled || answer.kind === 'refused') {
          return refreshCodexRuntimeUserHooksExclusively(home, getStatus, done, config)
        }
        // Pending answers still consult the complete stopgap memo/ledger on every preparation.
        const hashes =
          answer.kind === 'hashes'
            ? answer.hashes
            : readStopgapOrcaHashes(
                getManagedCodexHookHome(home),
                getManagedCommand(getManagedScriptPath())
              )
        const status = await installCodexHooksExclusively(home, hashes, getStatus, done, config)
        if (isHooksEnabled()) {
          return status
        }
        // Why: Off landed while the worker installed; take this home's hooks back out before launch.
        const stripped = await runCodexHookPassEffectsOffMain({
          mode: 'strip',
          runtimeHomePath: home,
          codexHashes: readEveryKnownCodexHookHashes()
        })
        return finishCodexHookPass(home, stripped, getStatus)
      }
      if (!reuseKey || !allowed || answer.kind !== 'hashes') {
        if (reuseKey) {
          this.completedLaunchPrep.delete(reuseKey)
        }
        return run()
      }
      return this.reuseCompletedPreparation(
        reuseKey,
        home,
        JSON.stringify([enabled, allowed, answer]),
        () => {
          enabled = isHooksEnabled()
          allowed = isWriteAllowed?.() ?? true
          answer = readKnownCodexHookAnswer() ?? CODEX_ANSWER_AWAITED
          return answer.kind === 'hashes' ? JSON.stringify([enabled, allowed, answer]) : null
        },
        run
      )
    }
    return runExclusivelyForRuntimeAndSystemTrustConfig(
      home,
      isWriteAllowed ? () => withCodexLegacyWritePermission(isWriteAllowed, prepare) : prepare
    )
  }

  // Reuse only a complete pass whose actual observations and fresh inputs still agree.
  async installForLaunchPrep(
    home: string,
    launchesCodex: boolean,
    isHooksEnabled: () => boolean,
    config?: CodexLaunchConfigPreparation,
    isWriteAllowed?: () => boolean
  ): Promise<HookStatus> {
    const key = launchPrepKey(launchesCodex ? 'codex-launch' : 'install', home)
    const run = (): Promise<HookStatus> =>
      this.prepareLocalInstall({
        home,
        launchesCodex,
        isHooksEnabled,
        isWriteAllowed,
        reuseKey: config ? `${key}\0config` : key,
        config
      })
    const status = await (config ? run() : dedupeInFlightRun(this.launchPrepInFlight, key, run))
    config?.complete()
    return status
  }

  async mirrorConfigForLaunchPrep(config?: CodexLaunchConfigPreparation): Promise<HookStatus> {
    const home = config?.pendingMirror()?.runtimeHomePath
    if (config && home) {
      const result = await runExclusivelyForRuntimeAndSystemTrustConfig(home, () =>
        this.reuseCompletedPreparation(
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
    home: string,
    getStatus: (home: string) => HookStatus,
    config?: CodexLaunchConfigPreparation
  ): Promise<HookStatus> {
    const key = `${launchPrepKey('refresh', home)}${config ? '\0config' : ''}`
    if (config && readKnownCodexHookAnswer()?.kind !== 'hashes') {
      this.completedLaunchPrep.delete(key)
      config.run()
      const status = await this.refreshRuntimeUserHooksForLaunchPrep(home, getStatus)
      config.complete()
      return status
    }
    const run = (): Promise<HookStatus> =>
      runExclusivelyForRuntimeAndSystemTrustConfig(home, () => {
        const refresh = (done?: () => void): Promise<HookStatus> =>
          refreshCodexRuntimeUserHooksExclusively(home, getStatus, done, config)
        const answer = readKnownCodexHookAnswer()
        if (answer?.kind !== 'hashes') {
          this.completedLaunchPrep.delete(key)
          return refresh()
        }
        return this.reuseCompletedPreparation(
          key,
          home,
          JSON.stringify(answer),
          () => JSON.stringify(readKnownCodexHookAnswer()),
          refresh
        )
      })
    const status = await (config ? run() : dedupeInFlightRun(this.launchPrepInFlight, key, run))
    config?.complete()
    return status
  }

  private async reuseCompletedPreparation(
    key: string,
    homePath: string,
    context: string,
    readContext: () => string | null,
    run: (onComplete?: () => void) => Promise<HookStatus>
  ): Promise<HookStatus> {
    const mirrorOnly = context === 'mirror'
    const before = await readInputs(homePath, undefined, mirrorOnly)
    if (readContext() !== context) {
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
          (await readInputs(homePath, isStillValid, mirrorOnly))?.digest === before.digest &&
          readContext() === context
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
