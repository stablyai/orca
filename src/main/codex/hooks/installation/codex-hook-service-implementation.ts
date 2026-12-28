import { win32 as pathWin32 } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { dedupeInFlightRun } from '#shared/concurrency/in-flight-run-dedupe'
import { wslHookLaunchRevision } from '../../../agent-hooks/installation/agent-hook-launch-state'
import { errorStatus } from '../../../agent-hooks/installation/managed-agent-hook-status-report'
import { refreshManagedScriptIfPresent } from '../../../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { writeManagedScript } from '../../../agent-hooks/installation/scripts/managed-hook-script-write'
import { getOrcaManagedCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { getManagedScriptPath } from '../definitions/codex-hook-definition'
import {
  refreshCodexRuntimeUserHooksExclusively,
  removeCodexHooksExclusively,
  removeCodexAccountHooks
} from './codex-hook-local-maintenance'
import { installCodexHooksRemote } from './codex-hook-remote-install'
import { getManagedScript } from '../definitions/codex-hook-script'
import { readCurrentCodexHookStatus } from '../reconciliation/codex-hook-status'
import { readEveryKnownCodexHookHashes } from '../../trust/hooks/codex-hook-hash-lookup'
import {
  captureCodexHookLaunch,
  waitForCodexHookRemoval,
  reconcileCodexHooks,
  resolveCodexHookAccountHomes
} from '../reconciliation/codex-hook-reconcile'
import { cleanupLegacyManagedHookRepresentations } from '../reconciliation/codex-hook-legacy-cleanup'
import { removeStaleWslRuntimeManagedHookTrustEntries } from '../../trust/hooks/codex-hook-trust-cleanup'
import { runExclusivelyForRuntimeAndSystemTrustConfig } from '../../trust/hooks/codex-hook-trust-queue'
import {
  getWslHookReconciliationAction,
  installManagedHooksIntoWslRuntime,
  isWslHookDistroBlocked,
  skippedWslHookInstallStatus,
  refreshWslRuntimeUserHooks
} from './codex-hook-wsl-runtime'
import { normalizeCodexTrustProjectPath as getWslReconciliationKey } from '../../trust/identity/codex-trust-identity'
import {
  createCodexWslRuntimeHookInstallPlan,
  isCodexWslRuntimeHome,
  type CodexWslRuntimeHookTarget,
  type WslCanonicalPathSettlement
} from './codex-wsl-hook-install-plan'
import {
  CodexHookLaunchPreparation,
  type CodexLaunchConfigPreparation
} from './codex-hook-launch-preparation'

export class CodexHookService {
  async refreshManagedScripts(): Promise<void> {
    this.localLaunchPreparation.clear()
    await refreshManagedScriptIfPresent(getManagedScriptPath(), getManagedScript())
  }

  private readonly wslReconciliationGeneration = new Map<string, number>()
  private readonly wslInstallsInFlight = new Map<string, Promise<AgentHookInstallStatus | null>>()
  private localLaunchPreparation = new CodexHookLaunchPreparation()

  private supersedeWslReconciliation(runtimeHomePath: string | null | undefined): number {
    if (!runtimeHomePath) {
      return 0
    }
    const key = getWslReconciliationKey(runtimeHomePath)
    const generation = (this.wslReconciliationGeneration.get(key) ?? 0) + 1
    this.wslReconciliationGeneration.set(key, generation)
    return generation
  }

  async installForRuntimeHome(
    runtimeHomePath: string | null | undefined,
    target?: CodexWslRuntimeHookTarget
  ): Promise<AgentHookInstallStatus | null> {
    const isCurrent = captureCodexHookLaunch(true)
    const generation = this.supersedeWslReconciliation(runtimeHomePath)
    let installedTrustConfigPath: string | null = null
    let installSucceeded = false
    // Canonical-path callbacks must wait for the async install to finish updating its flags.
    let markPrimaryInstallSettled!: () => void
    let reconciliationChain = new Promise<void>((resolve) => {
      markPrimaryInstallSettled = resolve
    })
    const reconcileSettledWslCanonicalPath = async (
      settlement: WslCanonicalPathSettlement
    ): Promise<void> => {
      if (!runtimeHomePath || !isCurrent()) {
        return
      }
      const key = getWslReconciliationKey(runtimeHomePath)
      const resolvedPlan =
        settlement.status === 'resolved'
          ? createCodexWslRuntimeHookInstallPlan(
              runtimeHomePath,
              target,
              () => settlement.canonicalPath
            )
          : null
      const action = getWslHookReconciliationAction({
        settlement,
        isCurrentGeneration: this.wslReconciliationGeneration.get(key) === generation,
        installedTrustConfigPath,
        resolvedTrustConfigPath: resolvedPlan?.trustConfigPath ?? null,
        installSucceeded
      })
      if (action === 'none') {
        return
      }
      // The probe settled after the install; the distro may have stopped since.
      const distro = resolvedPlan?.wslDistro ?? wslPlan?.wslDistro
      if (!distro || (await isWslHookDistroBlocked(distro)) || !isCurrent()) {
        return
      }
      if (action === 'remove') {
        try {
          removeStaleWslRuntimeManagedHookTrustEntries(
            pathWin32.join(runtimeHomePath, 'config.toml'),
            []
          )
        } catch (error) {
          console.warn('[codex-hook-service] failed to revoke stale WSL hook trust', error)
        }
        return
      }
      if (!resolvedPlan) {
        return
      }
      const status = await installManagedHooksIntoWslRuntime(resolvedPlan, isCurrent)
      if (!status) {
        return
      }
      if (status.state === 'error') {
        console.warn('[codex-hook-service] failed to reconcile WSL hook path', status.detail)
        return
      }
      installedTrustConfigPath = resolvedPlan.trustConfigPath
      installSucceeded = status.state === 'installed'
    }
    const onCanonicalPathSettled = (settlement: WslCanonicalPathSettlement): void => {
      const run = (): Promise<void> => reconcileSettledWslCanonicalPath(settlement)
      reconciliationChain = reconciliationChain.then(run, run)
      void reconciliationChain.catch((error: unknown) => {
        console.warn('[codex-hook-service] failed to reconcile WSL hook path', error)
      })
    }
    const wslPlan = createCodexWslRuntimeHookInstallPlan(
      runtimeHomePath,
      target,
      undefined,
      onCanonicalPathSettled
    )
    installedTrustConfigPath = wslPlan?.trustConfigPath ?? null
    try {
      const status = wslPlan ? await installManagedHooksIntoWslRuntime(wslPlan, isCurrent) : null
      installSucceeded = status?.state === 'installed'
      return status
    } finally {
      markPrimaryInstallSettled()
    }
  }

  installForRuntimeHomeSerialized(
    runtimeHomePath: string | null | undefined,
    target?: CodexWslRuntimeHookTarget
  ): Promise<AgentHookInstallStatus | null> {
    if (!runtimeHomePath) {
      return Promise.resolve(null)
    }
    const targetKey = target?.runtime === 'wsl' ? target.wslDistro?.trim().toLowerCase() : ''
    return dedupeInFlightRun(
      this.wslInstallsInFlight,
      `${getWslReconciliationKey(runtimeHomePath)}\0${targetKey ?? ''}\0${wslHookLaunchRevision('codex')}`,
      () => this.installForRuntimeHome(runtimeHomePath, target)
    )
  }

  async prepareRuntimeHomeForLaunch(
    runtimeHomePath: string | null | undefined,
    target: CodexWslRuntimeHookTarget | undefined,
    isHooksEnabled: () => boolean,
    launchesCodex: boolean,
    configPreparation?: CodexLaunchConfigPreparation,
    mirrorOnly: boolean | 'user-hooks' = false
  ): Promise<AgentHookInstallStatus> {
    if (mirrorOnly) {
      // WSL owns its own hooks.json. Never mirror host commands into the guest.
      const userHome =
        mirrorOnly === 'user-hooks' &&
        runtimeHomePath &&
        !isCodexWslRuntimeHome(runtimeHomePath, target)
          ? runtimeHomePath
          : undefined
      if (userHome && !isHooksEnabled()) {
        return this.refreshRuntimeUserHooksForLaunchPrep(userHome, configPreparation)
      }
      return this.localLaunchPreparation.mirrorConfigForLaunchPrep(configPreparation, userHome)
    }
    if (isHooksEnabled()) {
      // Install hooks into the managed account's launch home, where its Codex reads trust.
      if (runtimeHomePath && isCodexWslRuntimeHome(runtimeHomePath, target)) {
        // A stopped distro must not fall through to the host writer over UNC.
        return (
          (await this.installForRuntimeHomeSerialized(runtimeHomePath, target)) ??
          skippedWslHookInstallStatus(runtimeHomePath)
        )
      }
      return this.installForLaunchPrep(
        runtimeHomePath ?? undefined,
        launchesCodex,
        isHooksEnabled,
        configPreparation
      )
    }
    return (
      this.refreshRuntimeUserHooksForRuntimeHome(runtimeHomePath, target) ??
      (await this.refreshRuntimeUserHooksForLaunchPrep(
        runtimeHomePath ?? undefined,
        configPreparation
      ))
    )
  }

  refreshRuntimeUserHooksForRuntimeHome(
    runtimeHomePath: string | null | undefined,
    target?: CodexWslRuntimeHookTarget
  ): AgentHookInstallStatus | null {
    this.supersedeWslReconciliation(runtimeHomePath)
    const wslPlan = createCodexWslRuntimeHookInstallPlan(runtimeHomePath, target)
    return wslPlan ? refreshWslRuntimeUserHooks(wslPlan) : null
  }

  getStatus(...args: Parameters<typeof readCurrentCodexHookStatus>): AgentHookInstallStatus {
    return readCurrentCodexHookStatus(...args)
  }

  /** Explicit repairs can replace outdated real-home entries. */
  async reconcileHooks(): Promise<AgentHookInstallStatus> {
    this.localLaunchPreparation.clear()
    const writeScript = (): AgentHookInstallStatus | undefined => {
      try {
        writeManagedScript(getManagedScriptPath(), getManagedScript())
        return undefined
      } catch (error) {
        console.warn('[codex-hook-service] could not write the Codex hook script:', error)
        return errorStatus('codex', error)
      }
    }
    const firstFailure = writeScript()
    const failed = await reconcileCodexHooks({ convertOlderForms: true })
    const scriptFailure = firstFailure && writeScript()
    await cleanupLegacyManagedHookRepresentations()
    const status = this.getStatus(undefined, failed?.home)
    // Without entries nothing runs the script, so the ordinary status says it all.
    const failure = failed?.status ?? (status.managedHooksPresent ? scriptFailure : undefined)
    return failure ? { ...failure, managedHooksPresent: status.managedHooksPresent } : status
  }

  // Managed accounts pass their own CODEX_HOME; plain terminal launches skip waiting for Codex's answer.
  async install(
    runtimeHomePath: string = getOrcaManagedCodexHomePath(),
    launchesCodex = true,
    isHooksEnabled: () => boolean = () => true
  ): Promise<AgentHookInstallStatus> {
    this.localLaunchPreparation.clear()
    return this.localLaunchPreparation.install(runtimeHomePath, launchesCodex, isHooksEnabled)
  }

  // Reuse only a complete pass whose actual observations and fresh inputs still agree.
  async installForLaunchPrep(
    runtimeHomePath: string | undefined,
    launchesCodex: boolean,
    isHooksEnabled: () => boolean,
    configPreparation?: CodexLaunchConfigPreparation
  ): Promise<AgentHookInstallStatus> {
    const home = runtimeHomePath ?? getOrcaManagedCodexHomePath()
    const removal = launchesCodex && waitForCodexHookRemoval()
    if (removal && !(await removal)) {
      return this.localLaunchPreparation.mirrorConfigForLaunchPrep(configPreparation, home)
    }
    return this.localLaunchPreparation.installForLaunchPrep(
      home,
      launchesCodex,
      isHooksEnabled,
      configPreparation
    )
  }
  isConfigPreparationCurrent(runtimeHomePath: string): Promise<boolean> {
    return this.localLaunchPreparation.isConfigPreparationCurrent(runtimeHomePath)
  }
  refreshRuntimeUserHooksForLaunchPrep(
    runtimeHomePath?: string,
    configPreparation?: CodexLaunchConfigPreparation
  ): Promise<AgentHookInstallStatus> {
    return this.localLaunchPreparation.refreshRuntimeUserHooksForLaunchPrep(
      runtimeHomePath ?? getOrcaManagedCodexHomePath(),
      (home) => this.getStatus(home),
      configPreparation
    )
  }

  installRemote(
    sftp: SFTPWrapper,
    remoteHome: string,
    options?: { codexHomeDir?: string; deferTrustUntilConfigToml?: boolean }
  ): Promise<AgentHookInstallStatus> {
    return installCodexHooksRemote(sftp, remoteHome, options)
  }

  refreshRuntimeUserHooks(
    runtimeHomePath: string = getOrcaManagedCodexHomePath()
  ): Promise<AgentHookInstallStatus> {
    this.localLaunchPreparation.clear()
    return runExclusivelyForRuntimeAndSystemTrustConfig(runtimeHomePath, () =>
      this.refreshRuntimeUserHooksExclusively(runtimeHomePath)
    )
  }

  private refreshRuntimeUserHooksExclusively(
    runtimeHomePath: string
  ): Promise<AgentHookInstallStatus> {
    return refreshCodexRuntimeUserHooksExclusively(runtimeHomePath, (homePath) =>
      this.getStatus(homePath)
    )
  }

  async remove(): Promise<AgentHookInstallStatus> {
    // A new terminal must not join the cancelled account's in-flight lookup.
    this.localLaunchPreparation = new CodexHookLaunchPreparation()
    const accounts = await resolveCodexHookAccountHomes()
    if (accounts) {
      return removeCodexAccountHooks(accounts, () => this.removeSharedHooks())
    }
    return this.removeSharedHooks()
  }

  private removeSharedHooks(): Promise<AgentHookInstallStatus> {
    return runExclusivelyForRuntimeAndSystemTrustConfig(getOrcaManagedCodexHomePath(), () =>
      this.removeExclusively()
    )
  }

  private removeExclusively(): Promise<AgentHookInstallStatus> {
    // Include older Codex versions' hashes still held by the mirror.
    return removeCodexHooksExclusively(readEveryKnownCodexHookHashes(), () => this.getStatus())
  }
}
