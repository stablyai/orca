import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { toWindowsWslPath } from '../../shared/file-access/wsl-paths'
import { resolveLocalAccountRuntimeTarget } from '../../shared/agent-accounts/local-account-runtime'
import { CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE } from '../../shared/agent-accounts/claude/claude-sign-in-link'
import type { Store } from '../persistence/loading-store/store'
import { isWslDistroRunning } from '../wsl/discovery/wsl-background-distro-gate'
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
import type { ClaudeAccountSelectionTarget } from './selection/runtime-selection'
import type { ClaudeRuntimeAuthPreparation } from './runtime-auth/runtime-auth-types'
import type { ClaudeCommandConfig } from './sign-in/claude-command-process'

/** `readPath` exposes a guest configDir to the host through UNC on WSL. */
export type ClaudeAccountFolder = { configDir: string; readPath: string }

export class ClaudeRuntimeAuthService {
  readonly router: ClaudeProfileRouter
  private readonly wslRouter?: ClaudeWslProfileRouter
  private readonly dataRoot = getAppEnvironment().getPath('userData')
  private mutationQueue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly store: Pick<Store, 'getSettings'>,
    private readonly isDistroRunning: (distro: string) => Promise<boolean> = isWslDistroRunning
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
        usageError: error instanceof Error ? error.message : String(error)
      }
    }
  }

  async syncForCurrentSelection(
    target?: ClaudeAccountSelectionTarget,
    options?: { throwOnWslError?: boolean }
  ): Promise<void> {
    await this.serializeMutation(async () => {
      const wsl = this.wslRouteFor(target)
      if (wsl) {
        await (options?.throwOnWslError
          ? wsl.router.publish(wsl.distro)
          : this.publishWsl(wsl.router, wsl.distro))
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

  async prepareSystemDefaultSignIn(
    target?: ClaudeAccountSelectionTarget
  ): Promise<ClaudeCommandConfig> {
    const wsl = this.wslRouteFor(target)
    if (!wsl) {
      await this.router.waitForShellEnv()
      return {
        windowsPath: this.router.systemDefaultHome(),
        linuxPath: null,
        wslDistro: null,
        envConfigDir: this.router.userConfigDirAsSet() ?? null
      }
    }
    const { linuxPath, envConfigDir } = await wsl.router.systemDefaultSignInTarget(wsl.distro)
    return {
      windowsPath: toWindowsWslPath(linuxPath, wsl.distro),
      linuxPath,
      wslDistro: wsl.distro,
      envConfigDir
    }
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
      await this.router.removeAccount(accountId)
      return
    }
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
}
