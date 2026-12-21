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
  readEveryKnownCodexHookHashes,
  CODEX_HOOK_LAUNCH_WAIT_MS,
  readKnownCodexHookAnswer,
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
  lane: 'install' | 'codex-launch' | 'refresh' | 'mirror',
  runtimeHomePath: string
): string {
  return `${lane}\0${normalizeRuntimePathForComparison(runtimeHomePath)}`
}

type LocalInstallRequest = {
  home: string
  launchesCodex: boolean
  isHooksEnabled: () => boolean
  isWriteAllowed: () => boolean
  reuseKey?: string
  config?: CodexLaunchConfigPreparation
  answer?: CodexHookAnswer
}

async function runMirrorPass(
  runtimeHomePath: string,
  getStatus: (home: string) => AgentHookInstallStatus,
  config: CodexLaunchConfigPreparation,
  onComplete?: () => void
): Promise<AgentHookInstallStatus> {
  const effects = await runCodexHookPassEffectsOffMain({ mode: 'mirror', runtimeHomePath }, config)
  const status = getStatus(runtimeHomePath)
  if (effects.kind === 'written' && config.run()) {
    onComplete?.()
  }
  return status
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
    const keys = (['install', 'codex-launch', 'refresh', 'mirror'] as const).map(
      (lane) => `${launchPrepKey(lane, runtimeHomePath)}\0config`
    )
    if (!keys.some((key) => this.completedLaunchPrep.has(key))) {
      return false
    }
    const inputs = await readCodexLaunchPreparationInputs(runtimeHomePath)
    return (
      inputs !== null && keys.some((k) => this.completedLaunchPrep.get(k)?.inputs === inputs.digest)
    )
  }
  install(
    home: string,
    launchesCodex: boolean,
    isHooksEnabled: () => boolean,
    isWriteAllowed: () => boolean = () => true
  ): Promise<AgentHookInstallStatus> {
    this.clear()
    return this.prepareLocalInstall({ home, launchesCodex, isHooksEnabled, isWriteAllowed })
  }
  private async prepareLocalInstall(req: LocalInstallRequest): Promise<AgentHookInstallStatus> {
    const { home, launchesCodex, isHooksEnabled, isWriteAllowed, reuseKey, config } = req
    let answer =
      req.answer ??
      (await resolveCodexHookAnswerForLaunch(launchesCodex ? CODEX_HOOK_LAUNCH_WAIT_MS : 0)) ??
      CODEX_ANSWER_AWAITED
    if (config && answer.kind !== 'hashes') {
      if (reuseKey) {
        this.completedLaunchPrep.delete(reuseKey)
      }
      if (isHooksEnabled() && !isWriteAllowed()) {
        return this.mirrorConfigForLaunchPrep(
          home,
          (h) => readCodexHookHomeStatus(h, answer),
          config
        )
      }
      config.run()
      const lane = launchesCodex ? 'codex-launch' : 'install'
      return dedupeInFlightRun(this.launchPrepInFlight, launchPrepKey(lane, home), () =>
        this.prepareLocalInstall({ home, launchesCodex, isHooksEnabled, isWriteAllowed, answer })
      )
    }
    return runExclusivelyForRuntimeAndSystemTrustConfig(home, () => {
      // Recheck in the queue so an Off or mode veto that landed during hash lookup wins.
      let enabled = isHooksEnabled()
      let allowed = isWriteAllowed()
      const run = async (onComplete?: () => void): Promise<AgentHookInstallStatus> => {
        const getStatus = (h: string): AgentHookInstallStatus => readCodexHookHomeStatus(h, answer)
        if (enabled && !allowed) {
          return config ? runMirrorPass(home, getStatus, config) : getStatus(home)
        }
        if (!enabled || answer.kind === 'refused') {
          return refreshCodexRuntimeUserHooksExclusively(home, getStatus, onComplete, config)
        }
        // Pending answers still consult the complete stopgap memo/ledger on every preparation.
        const hashes =
          answer.kind === 'hashes'
            ? answer.hashes
            : readStopgapOrcaHashes(
                getManagedCodexHookHome(home),
                getManagedCommand(getManagedScriptPath())
              )
        const status = await installCodexHooksExclusively(
          home,
          hashes,
          getStatus,
          onComplete,
          config
        )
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
      if (!reuseKey || (enabled && !allowed) || answer.kind !== 'hashes') {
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
          allowed = isWriteAllowed()
          answer = readKnownCodexHookAnswer() ?? CODEX_ANSWER_AWAITED
          return answer.kind === 'hashes' ? JSON.stringify([enabled, allowed, answer]) : null
        },
        run
      )
    })
  }

  // Reuse only a complete pass whose actual observations and fresh inputs still agree.
  async installForLaunchPrep(
    home: string,
    launchesCodex: boolean,
    isHooksEnabled: () => boolean,
    config?: CodexLaunchConfigPreparation,
    isWriteAllowed: () => boolean = () => true
  ): Promise<AgentHookInstallStatus> {
    const key = launchPrepKey(launchesCodex ? 'codex-launch' : 'install', home)
    const run = (): Promise<AgentHookInstallStatus> =>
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

  async mirrorConfigForLaunchPrep(
    home: string,
    getStatus: (home: string) => AgentHookInstallStatus,
    config: CodexLaunchConfigPreparation
  ): Promise<AgentHookInstallStatus> {
    const key = `${launchPrepKey('mirror', home)}\0config`
    const status = await runExclusivelyForRuntimeAndSystemTrustConfig(home, () =>
      this.reuseCompletedPreparation(
        key,
        home,
        'mirror',
        () => 'mirror',
        (done) => runMirrorPass(home, getStatus, config, done)
      )
    )
    config.complete()
    return status
  }

  async refreshRuntimeUserHooksForLaunchPrep(
    home: string,
    getStatus: (home: string) => AgentHookInstallStatus,
    config?: CodexLaunchConfigPreparation
  ): Promise<AgentHookInstallStatus> {
    const key = `${launchPrepKey('refresh', home)}${config ? '\0config' : ''}`
    if (config && readKnownCodexHookAnswer()?.kind !== 'hashes') {
      this.completedLaunchPrep.delete(key)
      config.run()
      const status = await this.refreshRuntimeUserHooksForLaunchPrep(home, getStatus)
      config.complete()
      return status
    }
    const run = (): Promise<AgentHookInstallStatus> =>
      runExclusivelyForRuntimeAndSystemTrustConfig(home, () => {
        const refresh = (done?: () => void): Promise<AgentHookInstallStatus> =>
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
    run: (onComplete?: () => void) => Promise<AgentHookInstallStatus>
  ): Promise<AgentHookInstallStatus> {
    const before = await readCodexLaunchPreparationInputs(homePath)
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
          (await readCodexLaunchPreparationInputs(homePath, isStillValid))?.digest ===
            before.digest &&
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
