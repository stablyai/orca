import { existsSync } from 'node:fs'
import {
  hasAppImagePathEnvironment,
  resolveAppImageRuntimeIdentity
} from '../../updater/linux-package/appimage-runtime-identity'
import type { CliInstallEnvironment } from '../installation/cli-install-environment'
import type { CliInstallerOptions } from '../installation/cli-installer-contracts'
import {
  ensureAppImageExtractedRoot,
  getAppImageCacheRootPath,
  isAppImageExtractedLauncherPath,
  isAppImageInstalledLauncherCurrent,
  isAppImageInstalledLauncherOwnedBySibling,
  resolveAppImageExtractedRoot,
  resolveAppImageNamespacePath,
  resolveLegacyAppImageNamespacePath,
  type AppImageExtractedRoot,
  type AppImageExtractionOptions
} from './appimage-extracted-root'
import {
  pruneAppImageExtractedRoots,
  removeAppImageInstalledPayloads
} from './appimage-extraction-pruning'
import { withAppImageRegistrationLock } from './appimage-registration-lock'
import { isAppImageStableLauncherReady } from './appimage-stable-launcher'

/** The AppImage this app runs from, if any, and the extracted payload its command points into. */
export class CliAppImage {
  readonly path: string | null
  /** The environment names an AppImage that this process cannot prove it runs from. */
  readonly hasUnverifiedRuntime: boolean
  private readonly cacheRootPath: string
  private readonly extraction: AppImageExtractionOptions | null

  constructor(environment: CliInstallEnvironment, options: CliInstallerOptions) {
    const { platform, isPackaged, execPath, resourcesPath } = environment
    const hasExplicitPath = Object.hasOwn(options, 'appImagePath')
    const runtimeIdentity = { platform, execPath, resourcesPath }
    const verifiedRuntime = resolveAppImageRuntimeIdentity(runtimeIdentity)
    const isPackagedLinux = platform === 'linux' && isPackaged
    this.hasUnverifiedRuntime =
      isPackagedLinux && !hasExplicitPath && hasAppImagePathEnvironment() && !verifiedRuntime
    this.path = isPackagedLinux
      ? hasExplicitPath
        ? (options.appImagePath ?? null)
        : (verifiedRuntime?.appImagePath ?? null)
      : null
    this.cacheRootPath =
      options.appImageCacheRootPath ?? getAppImageCacheRootPath(environment.homePath)
    this.extraction = this.path
      ? {
          appImagePath: this.path,
          ...(!hasExplicitPath ? { runtimeIdentity } : {}),
          cacheRootPath: this.cacheRootPath,
          runExtract: options.appImageExtractRunner,
          deadlineAt: options.appImageDeadlineAt
        }
      : null
  }

  get isInUse(): boolean {
    return this.extraction !== null
  }

  resolveLauncherPath(): string | null {
    if (!this.extraction || !existsSync(this.extraction.appImagePath)) {
      return null
    }
    return resolveAppImageExtractedRoot(this.extraction)?.stableLauncherPath ?? null
  }

  isInstalledLauncherOutdated(): boolean {
    return this.extraction !== null && !isAppImageInstalledLauncherCurrent(this.extraction)
  }

  isInstalledLauncherOwnedBySibling(): boolean {
    return (
      isAppImageStableLauncherReady(this.cacheRootPath) &&
      this.extraction !== null &&
      isAppImageInstalledLauncherOwnedBySibling(this.extraction)
    )
  }

  ownsExtractedLauncher(targetPath: string, launcherName?: string): boolean {
    return (
      this.extraction !== null &&
      isAppImageExtractedLauncherPath(this.extraction, targetPath, launcherName)
    )
  }

  async ensurePayload(): Promise<AppImageExtractedRoot | null> {
    if (!this.extraction) {
      return null
    }
    const extractedRoot = await ensureAppImageExtractedRoot(this.extraction)
    if (!extractedRoot) {
      throw new Error(
        `Could not extract the Orca AppImage at ${this.path}. Check that it is executable and that ${this.cacheRootPath} has free space.`
      )
    }
    return extractedRoot
  }

  async pruneOtherPayloads(kept: AppImageExtractedRoot): Promise<void> {
    await pruneAppImageExtractedRoots(
      kept.rootPath,
      this.extraction ? resolveLegacyAppImageNamespacePath(this.extraction) : undefined
    )
  }

  async removePayloads(): Promise<void> {
    if (this.extraction) {
      await removeAppImageInstalledPayloads(resolveAppImageNamespacePath(this.extraction))
      await removeAppImageInstalledPayloads(resolveLegacyAppImageNamespacePath(this.extraction))
    }
  }

  /** One registration change at a time across Orca processes that share this cache. */
  runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    return this.extraction
      ? withAppImageRegistrationLock(this.cacheRootPath, operation, {
          deadlineAt: this.extraction.deadlineAt
        })
      : operation()
  }
}
