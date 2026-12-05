import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { toWindowsWslPath } from '../../shared/file-access/wsl-paths'
import { resolveLocalAccountRuntimeTarget } from '../../shared/agent-accounts/local-account-runtime'
import type { Store } from '../persistence/loading-store/store'
import {
  readWslDistroRunningState,
  type WslDistroRunningState
} from '../wsl/discovery/wsl-background-distro-gate'
import {
  getDefaultWslDistro,
  getWslHome,
  listWslDistrosAsync
} from '../wsl/discovery/distro-catalog'
import { ClaudeProfileRouter } from './profiles/routing/claude-profile-router'
import { ClaudeWslProfileRouter } from './profiles/wsl/claude-profile-wsl-router'
import { ClaudeProfileSurfaceError } from './profiles/claude-profile-report'
import {
  inspectClaudeProfileRemoval,
  removeClaudeProfileFolder
} from './profiles/claude-profile-removal'
import {
  installClaudeObservedConfigDirs,
  installClaudeProfileRouter,
  installClaudeWslProfileRouter
} from './profiles/routing/claude-profile-installed-router'
import { ClaudeObservedConfigDirs } from './profiles/routing/claude-observed-config-dirs'
import type {
  ClaudeAccountRemovalInspection,
  ClaudeAccountRemovalOptions
} from '../../shared/agent-accounts/managed-account-types'
import type { ClaudeAccountSelectionTarget } from './selection/runtime-selection'
import type { ClaudeRuntimeAuthPreparation } from './runtime-auth/runtime-auth-types'

export async function assertWslDistroCanRemoveAccount(
  distro: string,
  state: WslDistroRunningState,
  deleteHistory: boolean,
  listInstalled: () => Promise<string[]> = listWslDistrosAsync
): Promise<'run' | 'skip-removed-distro'> {
  if (state === 'unverifiable') {
    throw new ClaudeProfileSurfaceError(
      'unreadable',
      `Could not verify whether WSL distro ${distro} is running. Retry after WSL responds.`
    )
  }
  if (state === 'stopped') {
    if (deleteHistory) {
      throw new ClaudeProfileSurfaceError(
        'unreadable',
        `WSL distro ${distro} is not running. Start it to delete this account's conversations.`
      )
    }
    const installed = await listInstalled().catch(() => null)
    const distroExists =
      installed === null ||
      installed.some((d) => d.trim().toLowerCase() === distro.trim().toLowerCase())
    if (distroExists) {
      throw new ClaudeProfileSurfaceError(
        'unreadable',
        `WSL distro ${distro} is not running. Start it to remove this account's saved sign-in.`
      )
    }
    return 'skip-removed-distro'
  }
  return 'run'
}

/** `readPath` exposes a guest configDir to the host through UNC on WSL. */
export type ClaudeAccountFolder = { configDir: string; readPath: string }

export class ClaudeRuntimeAuthService {
  readonly router: ClaudeProfileRouter
  private readonly wslRouter?: ClaudeWslProfileRouter
  private readonly dataRoot = getAppEnvironment().getPath('userData')
  private mutationQueue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly store: Pick<Store, 'getSettings'>,
    private readonly readDistroState: (distro: string) => Promise<WslDistroRunningState> = (
      distro
    ) => readWslDistroRunningState(distro, { retryUnverifiable: true })
  ) {
    const args = { getSettings: () => store.getSettings(), dataRoot: this.dataRoot }
    this.router = new ClaudeProfileRouter(args)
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

  prepareForClaudeLaunch(
    target?: ClaudeAccountSelectionTarget
  ): Promise<ClaudeRuntimeAuthPreparation> {
    const wsl = this.wslRouteFor(target)
    return wsl ? wsl.router.prepareLaunch(wsl.distro) : this.router.prepareLaunch()
  }

  async prepareForRateLimitFetch(
    target?: ClaudeAccountSelectionTarget
  ): Promise<ClaudeRuntimeAuthPreparation> {
    const wsl = this.wslRouteFor(target)
    // Background quota polls must not boot stopped distros.
    if (wsl && (await this.readDistroState(wsl.distro)) !== 'running') {
      return {
        configDir: '',
        envPatch: {},
        provenance: 'profile:unavailable',
        usageError: `WSL distro ${wsl.distro} is not running.`
      }
    }
    try {
      return await (wsl ? wsl.router.preparation(wsl.distro) : this.router.preparation())
    } catch (error) {
      // An unavailable account must not interrupt polling other providers.
      return {
        configDir: '',
        envPatch: {},
        provenance: 'profile:unavailable',
        usageError: error instanceof Error ? error.message : String(error)
      }
    }
  }

  async syncForCurrentSelection(target?: ClaudeAccountSelectionTarget): Promise<void> {
    await this.serializeMutation(async () => {
      const wsl = this.wslRouteFor(target)
      if (wsl) {
        await this.publishWsl(wsl.router, wsl.distro)
      } else {
        this.router.publish()
      }
    })
  }

  /** Startup and rollback must not boot stopped distros. */
  async publishAll(): Promise<void> {
    await this.serializeMutation(async () => {
      this.router.publish()
      const router = this.wslRouter
      if (router) {
        const distros = await router.runningDistros()
        await Promise.all(distros.map((distro) => this.publishWsl(router, distro)))
      }
    })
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

  async inspectAccountRemoval(
    accountId: string,
    target: ClaudeAccountSelectionTarget,
    signal?: AbortSignal
  ): Promise<ClaudeAccountRemovalInspection> {
    if (signal?.aborted) {
      return { status: 'unavailable', reason: 'Measurement was cancelled.' }
    }
    const wsl = this.wslRouteFor(target)
    if (!wsl) {
      await this.router.waitForSetup(accountId)
      return inspectClaudeProfileRemoval({
        dataRoot: this.dataRoot,
        accountId,
        userHome: this.router.userHome,
        userConfigDir: this.router.userConfigDir(),
        signal
      })
    }
    const state = await this.readDistroState(wsl.distro)
    if (state !== 'running') {
      return {
        status: 'unavailable',
        reason:
          state === 'unverifiable'
            ? `Could not verify whether WSL distro ${wsl.distro} is running.`
            : `WSL distro ${wsl.distro} is not running.`
      }
    }
    try {
      return await wsl.router.inspectAccountRemoval(wsl.distro, accountId, signal)
    } catch (error) {
      return {
        status: 'unavailable',
        reason: error instanceof Error ? error.message : String(error)
      }
    }
  }

  async removeAccountFolder(
    accountId: string,
    target: ClaudeAccountSelectionTarget,
    options?: ClaudeAccountRemovalOptions
  ): Promise<void> {
    const deleteHistory = options?.deleteHistory === true
    const wsl = this.wslRouteFor(target)
    if (!wsl) {
      await this.router.waitForSetup(accountId)
      await removeClaudeProfileFolder({
        dataRoot: this.dataRoot,
        accountId,
        userHome: this.router.userHome,
        userConfigDir: this.router.userConfigDir(),
        deleteHistory
      })
      return
    }
    const state = await this.readDistroState(wsl.distro)
    if (
      (await assertWslDistroCanRemoveAccount(wsl.distro, state, deleteHistory)) ===
      'skip-removed-distro'
    ) {
      console.warn(
        `[claude-profile] Skipped cleaning the Claude account folder in removed WSL distro ${wsl.distro}.`
      )
      return
    }
    await wsl.router.removeAccount(wsl.distro, accountId, { deleteHistory })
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
}
