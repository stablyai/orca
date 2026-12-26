import { lstat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { toWindowsWslPath } from '../../shared/file-access/wsl-paths'
import { resolveLocalAccountRuntimeTarget } from '../../shared/agent-accounts/local-account-runtime'
import { CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE } from '../../shared/agent-accounts/claude/claude-sign-in-link'
import { errorMessage } from '../../shared/errors/error-message'
import type { Store } from '../persistence/loading-store/store'
import {
  deferUntilWslDistroRunning,
  isWslDistroRunning
} from '../wsl/discovery/wsl-background-distro-gate'
import { writeOnceWslDistroRuns } from '../wsl/discovery/wsl-write-once-running'
import { getDefaultWslDistro, getWslHome } from '../wsl/discovery/distro-catalog'
import { ClaudeProfileRouter } from './profiles/routing/claude-profile-router'
import { isClaudeAccountFolderMismatchedAsync } from './profiles/routing/claude-account-usage-preparation'
import { ClaudeWslProfileRouter } from './profiles/wsl/claude-profile-wsl-router'
import {
  installClaudeObservedConfigDirs,
  installClaudeProfileRouter,
  installClaudeWslProfileRouter
} from './profiles/routing/claude-profile-installed-router'
import { ClaudeObservedConfigDirs } from './profiles/routing/claude-observed-config-dirs'
import { watchClaudeProfileSettings } from './profiles/setup/claude-profile-settings-watch'
import { listClaudeProfileHomesWithCompletenessAsync } from './profiles/claude-profile-homes'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import type { ClaudeAccountSelectionTarget } from './selection/runtime-selection'
import type { ClaudeRuntimeAuthPreparation } from './runtime-auth/runtime-auth-types'

/** `readPath` exposes a guest configDir to the host through UNC on WSL. */
export type ClaudeAccountFolder = { configDir: string; readPath: string }

/** Startup and a selection share one waiting write per distro. */
const CLAUDE_ACCOUNT_WRITE = 'claude-account'

export class ClaudeRuntimeAuthService {
  readonly router: ClaudeProfileRouter
  private readonly wslRouter?: ClaudeWslProfileRouter
  private readonly stopSettingsWatch: () => void
  private readonly dataRoot = getAppEnvironment().getPath('userData')
  private readonly pendingProfileSettings = new Set<string>()
  private pendingProfileDiscovery = false
  private readonly refreshingProfileSettings = new Map<string, Promise<void>>()
  private readonly removingProfileAccounts = new Set<string>()
  private profileDiscoveryGeneration = 0
  private mutationQueue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly store: Pick<Store, 'getSettings'>,
    private readonly isDistroRunning: (distro: string) => Promise<boolean> = isWslDistroRunning
  ) {
    const args = { getSettings: () => store.getSettings(), dataRoot: this.dataRoot }
    this.router = new ClaudeProfileRouter(args)
    this.stopSettingsWatch = watchClaudeProfileSettings({
      ready: this.router.envReady,
      source: () => join(this.router.systemDefaultHome(), 'settings.json'),
      refresh: () => this.refreshProfileSettings(),
      retry: () =>
        this.refreshProfileSettings(
          this.pendingProfileDiscovery ? undefined : this.pendingProfileSettings
        )
    })
    installClaudeProfileRouter(this.router)
    installClaudeObservedConfigDirs(
      new ClaudeObservedConfigDirs(join(this.dataRoot, 'claude-observed-config-dirs.json'), () =>
        store.getSettings()
      )
    )
    this.wslRouter = process.platform === 'win32' ? new ClaudeWslProfileRouter(args) : undefined
    installClaudeWslProfileRouter(this.wslRouter)
    void this.publishAll().catch((error: unknown) => {
      console.warn('[claude-runtime-auth] Failed to publish the Claude account selection:', error)
    })
  }

  dispose(): void {
    this.stopSettingsWatch()
  }

  prepareForClaudeLaunch(
    target?: ClaudeAccountSelectionTarget,
    purpose?: 'launch' | 'push'
  ): Promise<ClaudeRuntimeAuthPreparation> {
    const wsl = this.wslRouteFor(target)
    return wsl ? wsl.router.prepareLaunch(wsl.distro, purpose) : this.router.prepareLaunch()
  }

  async prepareForRateLimitFetch(
    target?: ClaudeAccountSelectionTarget
  ): Promise<ClaudeRuntimeAuthPreparation> {
    const wsl = this.wslRouteFor(target)
    // Background quota polls must not boot stopped distros.
    if (wsl && !(await this.isDistroRunning(wsl.distro))) {
      return {
        configDir: '',
        envPatch: {},
        provenance: 'profile:unavailable',
        usageError: `WSL distro ${wsl.distro} is not running.`
      }
    }
    try {
      if (wsl) {
        return await wsl.router.preparation(wsl.distro)
      }
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const selected = this.router.selectedProfile()
        if (!selected) {
          return this.router.preparation()
        }
        const mismatched = await isClaudeAccountFolderMismatchedAsync(
          this.router,
          selected.accountId
        )
        const current = this.router.selectedProfile()
        if (current?.accountId !== selected.accountId) {
          continue
        }
        if (mismatched) {
          return {
            configDir: selected.home,
            envPatch: {},
            provenance: 'profile:unavailable',
            usageError: CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE
          }
        }
        return this.router.preparation()
      }
      return {
        configDir: '',
        envPatch: {},
        provenance: 'profile:unavailable',
        usageError: 'Claude account selection changed while reading auth.'
      }
    } catch (error) {
      // An unavailable account must not interrupt polling other providers.
      return {
        configDir: '',
        envPatch: {},
        provenance: 'profile:unavailable',
        usageError: errorMessage(error)
      }
    }
  }

  async syncForCurrentSelection(target?: ClaudeAccountSelectionTarget): Promise<void> {
    const wsl = this.wslRouteFor(target)
    if (wsl) {
      await writeOnceWslDistroRuns(wsl.distro, CLAUDE_ACCOUNT_WRITE, () =>
        this.serializeMutation(() => this.publishWsl(wsl.router, wsl.distro))
      )
      return
    }
    await this.serializeMutation(async () => this.router.publish())
  }

  /** Startup and rollback must not boot stopped distros: those get the selection once they run. */
  async publishAll(): Promise<void> {
    await this.serializeMutation(async () => {
      this.router.publish()
      const router = this.wslRouter
      if (router) {
        const distros = await router.accountDistros()
        await Promise.all(
          distros.map(async ({ distro, running }) => {
            if (running) {
              await this.publishWsl(router, distro)
            } else {
              this.publishOnceRunning(router, distro)
            }
          })
        )
      }
    })
  }

  private publishOnceRunning(router: ClaudeWslProfileRouter, distro: string): void {
    deferUntilWslDistroRunning(distro, CLAUDE_ACCOUNT_WRITE, () =>
      this.serializeMutation(() => this.publishWsl(router, distro))
    )
  }

  async prepareAccountFolder(
    accountId: string,
    target: ClaudeAccountSelectionTarget
  ): Promise<ClaudeAccountFolder> {
    const wsl = this.wslRouteFor(target)
    if (!wsl) {
      const home = await this.router.prepareAccount(accountId)
      return { configDir: home, readPath: home }
    }
    const home = await wsl.router.prepareAccount(wsl.distro, accountId)
    return { configDir: home, readPath: toWindowsWslPath(home, wsl.distro) }
  }

  async removeAccountFolder(
    accountId: string,
    target: ClaudeAccountSelectionTarget
  ): Promise<void> {
    const wsl = this.wslRouteFor(target)
    if (!wsl) {
      this.profileDiscoveryGeneration += 1
      this.removingProfileAccounts.add(accountId)
      try {
        await this.refreshingProfileSettings.get(accountId)?.catch(() => {})
        await this.router.removeAccount(accountId)
        this.pendingProfileSettings.delete(accountId)
      } finally {
        this.removingProfileAccounts.delete(accountId)
        this.profileDiscoveryGeneration += 1
      }
      return
    }
    // The delete below starts the distro anyway, so a selection still waiting goes first: a terminal
    // there must never follow the old one to the deleted folder.
    await this.serializeMutation(() => this.publishWsl(wsl.router, wsl.distro))
    // Deleted distros must not block account removal.
    await wsl.router.removeAccount(wsl.distro, accountId).catch((error: unknown) => {
      console.warn(
        `[claude-profile] Could not delete the Claude account folder in WSL ${wsl.distro}:`,
        error
      )
    })
  }

  /** Install skills and plugins in System default so accounts can share them. */
  getRuntimeConfigDir(target?: ClaudeAccountSelectionTarget): string {
    const effective = this.resolveTarget(target)
    const home =
      effective.runtime === 'wsl' && effective.wslDistro ? getWslHome(effective.wslDistro) : null
    return home ? join(home, '.claude') : this.router.systemDefaultHome()
  }

  // Guest failures must not block account removal; a later selection or startup retries publication.
  private async publishWsl(router: ClaudeWslProfileRouter, distro: string): Promise<void> {
    await router.publish(distro).catch((error: unknown) => {
      console.warn(`[claude-profile] Could not update the Claude account in WSL ${distro}:`, error)
    })
  }

  private wslRouteFor(
    target?: ClaudeAccountSelectionTarget
  ): { router: ClaudeWslProfileRouter; distro: string } | null {
    const effective = this.resolveTarget(target)
    const distro = effective.runtime === 'wsl' ? effective.wslDistro?.trim() : null
    return this.wslRouter && distro ? { router: this.wslRouter, distro } : null
  }

  /** An unspecified WSL distro uses the default, matching Claude launches. */
  private resolveTarget(target?: ClaudeAccountSelectionTarget): ClaudeAccountSelectionTarget {
    const effective =
      target ??
      // Ignore stale cross-platform WSL pins outside Windows.
      (process.platform === 'win32'
        ? resolveLocalAccountRuntimeTarget(this.store.getSettings())
        : { runtime: 'host' as const })
    if (effective.runtime !== 'wsl' || effective.wslDistro?.trim()) {
      return effective
    }
    const defaultDistro = getDefaultWslDistro()
    return defaultDistro ? { runtime: 'wsl', wslDistro: defaultDistro } : effective
  }

  private serializeMutation<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(fn, fn)
    this.mutationQueue = next.catch(() => {})
    return next
  }

  private async refreshProfileSettings(accountIds?: Iterable<string>): Promise<void> {
    const source = join(this.router.systemDefaultHome(), 'settings.json')
    try {
      await lstat(source)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return
      }
      this.pendingProfileDiscovery = true
      throw error
    }
    const discoveryGeneration = this.profileDiscoveryGeneration
    const removingAtDiscovery = new Set(this.removingProfileAccounts)
    const discovery =
      accountIds === undefined
        ? await listClaudeProfileHomesWithCompletenessAsync(this.dataRoot)
        : null
    if (discoveryGeneration !== this.profileDiscoveryGeneration) {
      this.pendingProfileDiscovery = true
      throw new Error('Claude profile discovery changed during refresh')
    }
    this.pendingProfileDiscovery = discovery !== null && !discovery.complete
    const managedHostAccountIds = new Set(
      this.store
        .getSettings()
        .claudeManagedAccounts.filter((account) => account.managedAuthRuntime !== 'wsl')
        .map((account) => account.id)
    )
    const ids = (
      discovery ? discovery.homes.map((home) => basename(dirname(home))) : [...(accountIds ?? [])]
    ).filter(
      (accountId) =>
        managedHostAccountIds.has(accountId) &&
        !removingAtDiscovery.has(accountId) &&
        !this.removingProfileAccounts.has(accountId)
    )
    let failed = false
    await Promise.all(ids.map((accountId) => this.refreshProfileSetting(accountId)))
    if (discoveryGeneration !== this.profileDiscoveryGeneration) {
      this.pendingProfileDiscovery = true
      throw new Error('Claude profile discovery changed during refresh')
    }
    for (const accountId of ids) {
      if (this.pendingProfileSettings.has(accountId)) {
        failed = true
      }
    }
    if (failed || this.pendingProfileDiscovery) {
      throw new Error('Some Claude profile settings could not be refreshed')
    }
  }

  private refreshProfileSetting(accountId: string): Promise<void> {
    const active = this.refreshingProfileSettings.get(accountId)
    if (active) {
      return active
    }
    const run = (async () => {
      if (this.removingProfileAccounts.has(accountId)) {
        return
      }
      try {
        await this.router.prepareAccount(accountId, 'refresh')
        this.pendingProfileSettings.delete(accountId)
      } catch (error) {
        this.pendingProfileSettings.add(accountId)
        console.warn(`[claude-profile] Could not refresh ${accountId}/settings.json:`, error)
      }
    })().finally(() => this.refreshingProfileSettings.delete(accountId))
    this.refreshingProfileSettings.set(accountId, run)
    return run
  }
}
