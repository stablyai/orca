import {
  lstatSync,
  mkdirSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import {
  getOrcaManagedCodexHomePath,
  getOrcaUserDataPath
} from '../../codex/configuration/homes/codex-home-paths'
import {
  isWindowsEpermError,
  retryOnWindowsEperm,
  type WindowsPermissionRetryOptions
} from '../managed-homes/host-codex-managed-home-ownership'
import type { CodexMirroredHomeStatus } from './runtime-home-service-types'
import { CodexRuntimeHomeState } from './runtime-home-service-state'

export abstract class CodexRuntimeHomePaths extends CodexRuntimeHomeState {
  protected getRuntimeHomePath(): string {
    return getOrcaManagedCodexHomePath()
  }

  /** Resolve config-mirror status without side effects; a ready null path means no mirror runs. */
  async getMirroredHostHomePathForStatus(
    permissionRetry?: WindowsPermissionRetryOptions
  ): Promise<CodexMirroredHomeStatus> {
    const matchesSelection = (expectedId: string, expectedPath: string): boolean => {
      const current = this.getSelfContainedManagedHostAccount()
      return current?.id === expectedId && current.managedHomePath === expectedPath
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const selfContainedAccount = this.getSelfContainedManagedHostAccount()
      if (selfContainedAccount) {
        let resolved = await this.resolveSelfContainedManagedHomeAsync(selfContainedAccount)
        if (!matchesSelection(selfContainedAccount.id, selfContainedAccount.managedHomePath)) {
          continue
        }
        if (
          resolved.kind === 'indeterminate' &&
          resolved.reason === 'temporarily-locked' &&
          isWindowsEpermError(resolved.error, permissionRetry?.platform)
        ) {
          const retried = await retryOnWindowsEperm(async () => {
            const next = await this.resolveSelfContainedManagedHomeAsync(selfContainedAccount)
            if (next.kind === 'indeterminate' && next.error !== undefined) {
              throw next.error
            }
            return next
          }, permissionRetry).catch(() => null)
          if (!matchesSelection(selfContainedAccount.id, selfContainedAccount.managedHomePath)) {
            continue
          }
          if (retried?.kind === 'ok') {
            resolved = retried.value
          } else if (retried?.kind === 'permission-denied') {
            return { kind: 'unavailable', reason: 'unreadable-for-user' }
          }
        }
        if (resolved.kind === 'indeterminate') {
          // An unreadable home cannot claim the healthy no-mirror status.
          return { kind: 'unavailable', reason: resolved.reason }
        }
        return { kind: 'ready', homePath: resolved.kind === 'owned' ? resolved.homePath : null }
      }
      if (this.isHostSystemDefaultRealHomeSelected()) {
        return { kind: 'ready', homePath: null }
      }
      return {
        kind: 'ready',
        homePath: join(getOrcaUserDataPath(), 'codex-runtime-home', 'home')
      }
    }
    return { kind: 'unavailable', reason: 'temporarily-locked' }
  }

  protected getRuntimeAuthPath(): string {
    return join(this.getRuntimeHomePath(), 'auth.json')
  }

  protected getSystemDefaultSnapshotPath(): string {
    return join(this.getRuntimeMetadataDir(), 'system-default-auth.json')
  }

  protected getRuntimeLogoutMarkerPath(): string {
    return join(this.getRuntimeMetadataDir(), 'system-default-runtime-logout.json')
  }

  protected getSharedRuntimeAuthProvenancePath(): string {
    return join(this.getRuntimeMetadataDir(), 'shared-runtime-auth-provenance.json')
  }

  protected getRuntimeMetadataDir(): string {
    const metadataDir = join(getAppEnvironment().getPath('userData'), 'codex-runtime-home')
    mkdirSync(metadataDir, { recursive: true })
    return metadataDir
  }

  protected getLegacyHostActiveHomePath(): string {
    return join(this.getRuntimeMetadataDir(), 'active', 'host', 'home')
  }

  protected getMigrationMarkerPath(): string {
    return join(this.getRuntimeMetadataDir(), 'migration-v1.json')
  }

  protected getMigrationDiagnosticsPath(): string {
    return join(this.getRuntimeMetadataDir(), 'migration-diagnostics.jsonl')
  }

  protected getManagedAccountsRoot(): string {
    return join(getAppEnvironment().getPath('userData'), 'codex-accounts')
  }

  protected repointLegacyActiveHomePointer(activeHomePath: string, runtimeHomePath: string): void {
    if (this.activeHomeAlreadyPointsToRuntimeHome(activeHomePath, runtimeHomePath)) {
      return
    }
    if (!this.legacyActiveHomeLinkIsReplaceable(activeHomePath)) {
      return
    }

    mkdirSync(runtimeHomePath, { recursive: true })
    mkdirSync(dirname(activeHomePath), { recursive: true })
    const nextLinkPath = `${activeHomePath}.next-${process.pid}-${Date.now()}`
    this.removeLegacyActiveHomeLinkIfOwned(nextLinkPath)
    try {
      symlinkSync(
        runtimeHomePath,
        nextLinkPath,
        process.platform === 'win32' && lstatSync(runtimeHomePath).isDirectory()
          ? 'junction'
          : undefined
      )
      try {
        renameSync(nextLinkPath, activeHomePath)
      } catch (error) {
        if (!this.legacyActiveHomeLinkIsReplaceable(activeHomePath)) {
          throw error
        }
        this.removeLegacyActiveHomeLinkIfOwned(activeHomePath)
        renameSync(nextLinkPath, activeHomePath)
      }
    } finally {
      this.removeLegacyActiveHomeLinkIfOwned(nextLinkPath)
    }
  }

  protected activeHomeAlreadyPointsToRuntimeHome(
    activeHomePath: string,
    runtimeHomePath: string
  ): boolean {
    try {
      return this.linkTargetsMatch(readlinkSync(activeHomePath), activeHomePath, runtimeHomePath)
    } catch {
      return false
    }
  }

  protected linkTargetsMatch(
    linkTarget: string,
    linkPath: string,
    expectedTargetPath: string
  ): boolean {
    const resolvedLinkTarget = isAbsolute(linkTarget)
      ? resolve(linkTarget)
      : resolve(dirname(linkPath), linkTarget)
    return resolvedLinkTarget === resolve(expectedTargetPath)
  }

  protected legacyActiveHomeLinkIsReplaceable(activeHomePath: string): boolean {
    try {
      const stat = lstatSync(activeHomePath)
      return stat.isSymbolicLink() || this.isWindowsReadableLink(activeHomePath)
    } catch {
      return true
    }
  }

  protected legacyActiveHomePathExists(activeHomePath: string): boolean {
    try {
      lstatSync(activeHomePath)
      return true
    } catch {
      return false
    }
  }

  protected removeLegacyActiveHomeLinkIfOwned(activeHomePath: string): void {
    try {
      const stat = lstatSync(activeHomePath)
      if (stat.isSymbolicLink()) {
        unlinkSync(activeHomePath)
      } else if (this.isWindowsReadableLink(activeHomePath)) {
        rmdirSync(activeHomePath)
      }
    } catch {
      // Missing or inaccessible temporary links are handled by the caller.
    }
  }

  protected isWindowsReadableLink(targetPath: string): boolean {
    if (process.platform !== 'win32') {
      return false
    }
    try {
      readlinkSync(targetPath)
      return true
    } catch {
      return false
    }
  }
}
