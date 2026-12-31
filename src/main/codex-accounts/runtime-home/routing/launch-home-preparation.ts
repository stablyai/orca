import { join } from 'node:path'
import type { CodexAccountSelectionTarget } from '#shared/agent-accounts/codex/codex-selection-lane'
import {
  CodexGlobalInstructionsOverrideError,
  isCodexGlobalInstructionsOverrideRequired,
  verifyCodexGlobalInstructionsOverrideForLaunch
} from '../../../codex/configuration/homes/codex-global-instructions-override'
import {
  CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY,
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath,
  syncSystemCodexResourcesIntoManagedHome
} from '../../../codex/configuration/homes/codex-home-paths'
import { syncSystemConfigIntoManagedCodexHome } from '../../../codex/configuration/settings/codex-config-mirror'
import { startSystemCodexSessionBridgeInBackground } from '../../../codex/history/bridges/codex-session-bridge'
import { resolveHostCodexSessionSourceHome } from '../../../codex/history/rollouts/codex-session-source-home'
import type { CodexAccountHistoryPasses } from '../../../codex/history/shared-store/codex-account-history-passes'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { Store } from '../../../persistence/loading-store/store'
import { getWslHomeAsync } from '../../../wsl/discovery/distro-catalog'
import { blockedWslDistroForExec } from '../../../wsl/discovery/wsl-background-exec-gate'
import type { SharedMirrorUpkeep } from '../credentials/shared-mirror-upkeep'
import type { CodexHomeLaunchOptions } from '../runtime-home-service-types'
import type { SharedCodexHomeLayout } from '../shared-codex-home-layout'
import type { LegacyWslAuthDrains } from '../wsl/legacy-wsl-auth-drains'
import type { WslAccountHistory } from '../wsl/wsl-account-history'
import { getWslSystemCodexHomePath, resolveWslDefaultTarget } from '../wsl/wsl-codex-home-paths'
import type { WslCodexHomes } from '../wsl/wsl-codex-homes'
import { syncWslConfigAndGlobalInstructionsForLaunch } from '../wsl/wsl-launch-config-sync'
import { isCodexHistorySharedAcrossAccounts } from './codex-history-sharing'
import type { HostAccountHistory } from './host-account-history'
import type { HostAccountSelection } from './host-account-selection'
import type { HostLaunchHomeLookup } from './host-launch-home-lookup'
import type { HostSelectionSync } from './host-selection-sync'
import type { ManagedHomeLaunch } from './managed-home-launch'
import {
  assertStableHostLaunchHome,
  prepareHostAccountHistoryForLaunch,
  prepareHostManagedAccountLaunch,
  type VerifiedStableHostLaunchHome
} from './runtime-home-launch-fencing'
import {
  isHostHistorySourceInWsl,
  type SystemDefaultSessionMigration
} from './system-default-session-migration'

/** Readies the home a Codex launch will run in, on this host or in a distro, and returns its path. */
export class LaunchHomePreparation {
  constructor(
    private readonly deps: {
      store: Pick<Store, 'getSettings'>
      layout: Pick<SharedCodexHomeLayout, 'getRuntimeHomePath'>
      selection: HostAccountSelection
      selectionSync: Pick<HostSelectionSync, 'sync'>
      launchHomes: Pick<HostLaunchHomeLookup, 'resolveLaunchHomeAsync'>
      managedHomes: Pick<ManagedHomeLaunch, 'prepare'>
      mirrorUpkeep: Pick<
        SharedMirrorUpkeep,
        'copyLoginIntoEmptySystemHome' | 'reconcileForRetainedPanes'
      >
      history: HostAccountHistory
      historyPasses: Pick<CodexAccountHistoryPasses, 'isPreparedForLaunch' | 'reportMoves'>
      sessionMigration: Pick<SystemDefaultSessionMigration, 'recordLaunch'>
      wslHomes: Pick<WslCodexHomes, 'getSelectedHomePath'>
      wslHistory: Pick<WslAccountHistory, 'prepare'>
      legacyWslDrains: Pick<LegacyWslAuthDrains, 'start'>
    }
  ) {}

  /** Prepare the launch home without waiting for background history bridging. */
  prepare(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: CodexHomeLaunchOptions
  ): Promise<string | null> {
    return this.prepareHome(target, launchEnv, options, false)
  }

  /** Prepares the launch home after its account's history is linked. */
  async prepareWithHistory(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: CodexHomeLaunchOptions
  ): Promise<string | null> {
    const { store, selection, history } = this.deps
    if (options?.reusePreparedLaunch) {
      if (target?.runtime === 'wsl') {
        throw launchAccountFencedError()
      }
      return this.prepare(target, launchEnv, options)
    }
    if (options?.assertHome) {
      await assertStableHostLaunchHome({
        assertHome: options.assertHome,
        resolveReadOnly: () => this.deps.launchHomes.resolveLaunchHomeAsync(launchEnv, true)
      })
    }
    if (target?.runtime !== 'wsl') {
      await prepareHostAccountHistoryForLaunch({
        assertHome: options?.assertHome,
        getSelfContainedAccount: () => selection.getSelfContainedAccount(),
        resolveSelfContainedHomeAsync: (account) => selection.resolveHomeAsync(account),
        isHistoryShared: () => isCodexHistorySharedAcrossAccounts(store.getSettings()),
        prepareAccountHistory: (accountHome) => history.prepare(accountHome, { forLaunch: true })
      })
      history.prepareAllInBackground()
      history.importInBackground()
      return this.prepareHome(target, launchEnv, options, true)
    }
    const { wslHomes, legacyWslDrains, wslHistory } = this.deps
    const wslTarget = resolveWslDefaultTarget(target)
    const requireRunning = options?.requireRunning
    // A passive restore reaches this before its hold (#35813); the probe, drain, sync and bridge
    // below would each start a stopped distro. A user act passes and does them all.
    if (!requireRunning && (await blockedWslDistroForExec(wslTarget.wslDistro))) {
      return wslHomes.getSelectedHomePath(wslTarget, { probeHome: false })
    }
    await requireRunning?.()
    const distro = wslTarget.wslDistro?.trim()
    if (distro && process.platform === 'win32') {
      // Warm the guest-home cache off the main thread, so the sync reads below skip a 5 s wsl.exe.
      await getWslHomeAsync(distro)
      await requireRunning?.()
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const homePath = wslHomes.getSelectedHomePath(wslTarget)
      // Drain potentially fresher retired-home credentials before the first direct-home spawn.
      await legacyWslDrains.start(wslTarget, { throwOnFailure: true })
      await requireRunning?.()
      // Codex must start on linked history (and the guest's sqlite_home line) in this home.
      await wslHistory.prepare(wslTarget, homePath)
      // WSL moves aren't counted, but an install with only WSL homes still reports how many.
      this.deps.historyPasses.reportMoves()
      await requireRunning?.()
      await syncWslConfigAndGlobalInstructionsForLaunch(wslTarget, homePath, !requireRunning)
      // Each step above only logs a stop.
      await requireRunning?.()
      if (
        options?.launchesCodex !== false &&
        isCodexGlobalInstructionsOverrideRequired(store.getSettings())
      ) {
        const wslSystemHomePath = getWslSystemCodexHomePath(wslTarget)
        if (!wslSystemHomePath) {
          const distroLabel = wslTarget.wslDistro?.trim() || 'default WSL distro'
          throw new CodexGlobalInstructionsOverrideError({
            reason: 'missing-global-override',
            systemOverridePath: `~/.codex/${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} (${distroLabel})`,
            managedOverridePath: homePath
              ? join(homePath, CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY)
              : undefined,
            message: `Codex launch stopped: global ${CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY} is required by Orca settings, but Orca could not resolve the WSL global Codex home for ${distroLabel}.`
          })
        }
        await verifyCodexGlobalInstructionsOverrideForLaunch({
          managedHomePath: homePath,
          systemHomePath: wslSystemHomePath,
          preferCopy: true
        })
      }
      // Re-read selection after async prep so a concurrent account switch prepares and returns the new home.
      if (wslHomes.getSelectedHomePath(wslTarget) === homePath) {
        return homePath
      }
    }
    throw launchAccountFencedError('the Codex account kept changing while the launch was prepared')
  }

  private async prepareHome(
    target?: CodexAccountSelectionTarget,
    launchEnv?: NodeJS.ProcessEnv,
    options?: CodexHomeLaunchOptions,
    ensureHistoryPrepared = false
  ): Promise<string | null> {
    const { store, selection, launchHomes, historyPasses, mirrorUpkeep } = this.deps
    const assertStableHome = (): Promise<VerifiedStableHostLaunchHome | null> =>
      options?.assertHome
        ? assertStableHostLaunchHome({
            assertHome: options.assertHome,
            resolveReadOnly: () => launchHomes.resolveLaunchHomeAsync(launchEnv, true)
          })
        : Promise.resolve(null)
    const sharedBefore = isCodexHistorySharedAcrossAccounts(store.getSettings())
    const initialStableHome = await assertStableHome()
    if (
      options?.assertHome &&
      options.reusePreparedLaunch &&
      isCodexHistorySharedAcrossAccounts(store.getSettings()) !== sharedBefore
    ) {
      throw launchAccountFencedError()
    }
    if (target?.runtime === 'wsl') {
      const { wslHomes, legacyWslDrains, wslHistory } = this.deps
      const wslTarget = resolveWslDefaultTarget(target)
      const homePath = wslHomes.getSelectedHomePath(wslTarget)
      void legacyWslDrains.start(wslTarget)
      // No caller prepares a WSL launch synchronously; the async path awaits this sync.
      void syncWslConfigAndGlobalInstructionsForLaunch(wslTarget, homePath)
      void wslHistory.prepare(wslTarget, homePath)
      return homePath
    }
    const hadSelfContainedAccount =
      Boolean(initialStableHome?.selfContained) || selection.getSelfContainedAccount() !== null
    const perAccountHome = await prepareHostManagedAccountLaunch({
      options,
      sharedBefore,
      initialStableHome,
      getSelfContainedAccount: () => selection.getSelfContainedAccount(),
      isHistoryShared: () => isCodexHistorySharedAcrossAccounts(store.getSettings()),
      isPreparedForLaunch: (homePath, shared) =>
        historyPasses.isPreparedForLaunch(homePath, shared),
      ensureHistoryPrepared:
        ensureHistoryPrepared && !options?.assertHome
          ? (homePath) => this.deps.history.prepare(homePath, { forLaunch: true })
          : undefined,
      resolveSelfContainedHomeAsync: (account) => selection.resolveHomeAsync(account),
      prepareManagedHome: (account, unavailable, deferConfigSync, assertHome, preResolved) =>
        this.deps.managedHomes.prepare(
          account,
          unavailable,
          deferConfigSync,
          assertHome,
          preResolved
        )
    })
    const verifyOverrideIfRequired = async (managedHomePath: string | null): Promise<void> => {
      if (
        options?.launchesCodex !== false &&
        isCodexGlobalInstructionsOverrideRequired(store.getSettings())
      ) {
        await verifyCodexGlobalInstructionsOverrideForLaunch({ managedHomePath })
      }
    }
    if (perAccountHome) {
      await verifyOverrideIfRequired(perAccountHome)
      return perAccountHome
    }
    if (options?.assertHome && hadSelfContainedAccount) {
      await assertStableHome()
    }
    if (selection.isSystemDefaultRealHomeSelected(launchEnv)) {
      // Null leaves CODEX_HOME uninjected; refresh the retired mirror only for retained panes.
      mirrorUpkeep.copyLoginIntoEmptySystemHome()
      mirrorUpkeep.reconcileForRetainedPanes()
      await verifyOverrideIfRequired(null)
      return null
    }
    this.deps.sessionMigration.recordLaunch(launchEnv)
    this.deps.selectionSync.sync(launchEnv)
    if (options?.assertHome) {
      await assertStableHome()
    }
    syncSystemCodexResourcesIntoManagedHome()
    const runtimeHomePath = this.deps.layout.getRuntimeHomePath()
    await verifyOverrideIfRequired(runtimeHomePath)
    if (options?.reusePreparedLaunch) {
      return runtimeHomePath
    }
    if (options?.deferConfigSync) {
      options.deferConfigSync({
        runtimeHomePath: getOrcaManagedCodexHomePath(),
        systemHomePath: getSystemCodexHomePath()
      })
    } else {
      syncSystemConfigIntoManagedCodexHome()
    }
    // Keep large history scans off the launch path.
    if (
      isCodexHistorySharedAcrossAccounts(store.getSettings()) &&
      !isHostHistorySourceInWsl(store.getSettings())
    ) {
      void startSystemCodexSessionBridgeInBackground(
        {},
        resolveHostCodexSessionSourceHome(store.getSettings())
      )
    }
    return runtimeHomePath
  }
}
