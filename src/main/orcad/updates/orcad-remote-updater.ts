import { access, constants } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { UpdateCheckOptions, UpdateStatus } from '../../../shared/updater/update-status-types'
import type {
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import {
  ORCAD_TARBALL_LAUNCHER_REL,
  ORCAD_TARBALL_RELEASES_DIR,
  isOrcadTarballWritable,
  isSafeOrcadReleaseVersion,
  orcadTarballAssetName,
  resolveOrcadCurrentReleasePath,
  safeRealpath,
  switchOrcadCurrentRelease,
  type OrcadTarballInstall
} from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-layout'
import { withOrcadInstallLock } from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-lock'
import { migrateFlatOrcadInstallUnlocked } from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-migration'
import { writeOrcadUpdateState } from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-update-state'
import { getMainHttpClient, type MainHttpClient } from '../../network/http-client'
import type { extractRuntimeArchive } from '../../node-runtime/runtime-archive-download'
import { resolveLatestStableOrcadRelease, type OrcadReleaseCandidate } from './orcad-release-source'
import { stageOrcadTarballRelease, type StagedOrcadRelease } from './orcad-release-staging'
import { consumePreviousOrcadRollbackStatus } from './orcad-update-health'

const DEFAULT_RESTART_DELAY_MS = 150
const BUSY_MESSAGE = 'This server is already updating. Check again once it finishes.'

type UpdaterOperation = 'check' | 'download' | 'install'

export type OrcadRemoteUpdaterInput = {
  install: OrcadTarballInstall
  supervised: boolean
  requestRestart: () => boolean
  platform?: NodeJS.Platform
  arch?: string
  fetcher?: MainHttpClient['fetch']
  extractArchive?: typeof extractRuntimeArchive
  probeLauncher?: (launcherPath: string) => Promise<string | null>
  releaseBaseUrl?: string
  env?: NodeJS.ProcessEnv
  restartDelayMs?: number
  initialWritable?: boolean
  initialStatus?: UpdateStatus
  checkAlive?: (pid: number) => boolean
}

function manualSupport(
  reason: RemoteServerUpdaterSnapshot['support']['reason']
): RemoteServerUpdaterSnapshot['support'] {
  return { installMode: 'unsupported-headless-serve', automatic: false, reason }
}

export class OrcadRemoteUpdater {
  private status: UpdateStatus
  private cachedWritable: boolean
  private candidate: OrcadReleaseCandidate | null = null
  private pending: StagedOrcadRelease | null = null
  private downloadTask: Promise<void> | null = null
  private activeOperation: UpdaterOperation | null = null
  private migratedPreviousRelease: string | null = null

  constructor(private readonly input: OrcadRemoteUpdaterInput) {
    this.cachedWritable = input.initialWritable ?? true
    this.status = input.initialStatus ?? { state: 'idle' }
  }

  /** Probe install writability and consume any rollback notice once at startup without blocking the event loop. */
  static async create(input: OrcadRemoteUpdaterInput): Promise<OrcadRemoteUpdater> {
    const [initialWritable, rollbackStatus] = await Promise.all([
      input.initialWritable !== undefined
        ? Promise.resolve(input.initialWritable)
        : isOrcadTarballWritable(input.install.installRoot),
      input.initialStatus !== undefined
        ? Promise.resolve(input.initialStatus)
        : consumePreviousOrcadRollbackStatus(input.install, input.checkAlive)
    ])
    return new OrcadRemoteUpdater({
      ...input,
      initialWritable,
      initialStatus: rollbackStatus ?? { state: 'idle' }
    })
  }

  private isSupportedPlatform(): boolean {
    const platform = this.input.platform ?? process.platform
    const arch = this.input.arch ?? process.arch
    return orcadTarballAssetName(platform, arch) !== null
  }

  private cachedSupport(): RemoteServerUpdaterSnapshot['support'] {
    if (!this.input.supervised || !this.isSupportedPlatform() || !this.cachedWritable) {
      return manualSupport('manual-service-update-required')
    }
    return { installMode: 'supervised-headless-serve', automatic: true, reason: 'available' }
  }

  /** Revalidate filesystem writability at update admission and refresh the cached support snapshot. */
  private async refreshSupport(): Promise<RemoteServerUpdaterSnapshot['support']> {
    if (!this.input.supervised || !this.isSupportedPlatform()) {
      return manualSupport('manual-service-update-required')
    }
    this.cachedWritable = await isOrcadTarballWritable(this.input.install.installRoot)
    return this.cachedSupport()
  }

  canAdvertise(): boolean {
    return this.cachedSupport().automatic
  }

  private snapshot(runtimeId: string): RemoteServerUpdaterSnapshot {
    return {
      appVersion: this.input.install.version,
      runtimeId,
      support: this.cachedSupport(),
      status: this.status
    }
  }

  /** Synchronously claim exclusive admission before any await so concurrent RPCs cannot interleave. */
  private acquireOperation(operation: UpdaterOperation): void {
    if (this.activeOperation !== null) {
      throw new Error(BUSY_MESSAGE)
    }
    this.activeOperation = operation
  }

  /** Exposed for deterministic tests that await background download settlement. */
  waitForDownload(): Promise<void> {
    return this.downloadTask ?? Promise.resolve()
  }

  /** Versions currently referenced by this updater that background pruning must preserve. */
  protectedVersions = (): string[] =>
    [this.candidate?.version, this.pending?.version].filter((v): v is string => Boolean(v))

  isIdle = (): boolean => this.activeOperation === null && this.pending === null

  /** Pure in-memory status read so status.get and updater.getStatus do not hit disk. */
  getSnapshot = (runtimeId: string): Promise<RemoteServerUpdaterSnapshot> =>
    Promise.resolve(this.snapshot(runtimeId))

  check = async (
    runtimeId: string,
    _options?: UpdateCheckOptions
  ): Promise<RemoteServerUpdaterSnapshot> => {
    this.acquireOperation('check')
    try {
      if (!(await this.refreshSupport()).automatic) {
        throw new Error('remote_update_manual_required')
      }
      this.status = { state: 'checking', userInitiated: true }
      const lookup = await resolveLatestStableOrcadRelease({
        arch: this.input.install.arch,
        currentVersion: this.input.install.version,
        fetcher: this.input.fetcher ?? getMainHttpClient().fetch,
        releaseBaseUrl: this.input.releaseBaseUrl,
        env: this.input.env
      })
      if (lookup.kind === 'error') {
        this.candidate = null
        this.status = {
          state: 'error',
          message: lookup.message,
          retryable: true,
          userInitiated: true
        }
        return this.snapshot(runtimeId)
      }
      if (lookup.kind === 'not-available') {
        this.candidate = null
        this.pending = null
        this.status = { state: 'not-available', userInitiated: true }
        return this.snapshot(runtimeId)
      }
      this.candidate = lookup.candidate
      if (this.pending && this.pending.version !== lookup.candidate.version) {
        this.pending = null
      }
      this.status = { state: 'available', version: lookup.candidate.version, changelog: null }
      return this.snapshot(runtimeId)
    } finally {
      this.activeOperation = null
    }
  }

  download = async (runtimeId: string): Promise<RemoteServerUpdaterSnapshot> => {
    this.acquireOperation('download')
    let handedOff = false
    try {
      if (!(await this.refreshSupport()).automatic) {
        throw new Error('remote_update_manual_required')
      }
      if (this.status.state !== 'available' || !this.candidate) {
        throw new Error('remote_update_not_available')
      }
      const candidate = this.candidate
      this.pending = null
      this.status = { state: 'downloading', version: candidate.version, percent: 0 }
      // Run download and extraction in the background so the updater.download RPC returns immediately.
      const task = stageOrcadTarballRelease({
        install: this.input.install,
        candidate,
        fetcher: this.input.fetcher ?? getMainHttpClient().fetch,
        extractArchive: this.input.extractArchive,
        probeLauncher: this.input.probeLauncher,
        checkAlive: this.input.checkAlive,
        onProgress: (percent) => {
          if (this.status.state === 'downloading' && percent > this.status.percent) {
            this.status = { state: 'downloading', version: candidate.version, percent }
          }
        }
      })
        .then((staged) => {
          this.pending = staged
          this.status = { state: 'downloaded', version: staged.version }
        })
        .catch((error: unknown) => {
          this.status = {
            state: 'error',
            version: candidate.version,
            message: error instanceof Error ? error.message : String(error),
            failurePhase: 'download',
            retryable: true
          }
        })
        .finally(() => {
          if (this.downloadTask === task) {
            this.downloadTask = null
          }
          if (this.activeOperation === 'download') {
            this.activeOperation = null
          }
        })
      this.downloadTask = task
      handedOff = true
      return this.snapshot(runtimeId)
    } finally {
      if (!handedOff) {
        this.activeOperation = null
      }
    }
  }

  install = async (runtimeId: string): Promise<RemoteServerUpdateInstallResult> => {
    this.acquireOperation('install')
    let committed = false
    try {
      if (!(await this.refreshSupport()).automatic) {
        throw new Error('remote_update_manual_required')
      }
      if (this.status.state !== 'downloaded' || !this.pending) {
        throw new Error('remote_update_not_downloaded')
      }
      const pending = this.pending
      const installRoot = this.input.install.installRoot
      const targetDir = join(installRoot, ...pending.releaseRelative.split('/'))
      await withOrcadInstallLock(
        installRoot,
        async () => {
          await access(join(targetDir, ...ORCAD_TARBALL_LAUNCHER_REL.split('/')), constants.X_OK)
          let previousRelease: string
          let rollbackFromVersion = this.input.install.version
          if (this.input.install.layout === 'flat') {
            previousRelease =
              this.migratedPreviousRelease ??
              (await migrateFlatOrcadInstallUnlocked(installRoot, this.input.install.version))
            this.migratedPreviousRelease = previousRelease
          } else {
            // Roll back to the installation's latest healthy `current` release rather than an older profile's release.
            const [liveCurrent, releasesResolved] = await Promise.all([
              resolveOrcadCurrentReleasePath(installRoot),
              safeRealpath(join(installRoot, ORCAD_TARBALL_RELEASES_DIR))
            ])
            const liveCurrentName =
              liveCurrent && dirname(liveCurrent) === releasesResolved
                ? basename(liveCurrent)
                : null
            if (
              liveCurrentName &&
              isSafeOrcadReleaseVersion(liveCurrentName) &&
              liveCurrentName !== pending.version
            ) {
              previousRelease = `${ORCAD_TARBALL_RELEASES_DIR}/${liveCurrentName}`
              rollbackFromVersion = liveCurrentName
            } else {
              previousRelease = `${ORCAD_TARBALL_RELEASES_DIR}/${basename(this.input.install.releaseRoot)}`
            }
          }
          await writeOrcadUpdateState(installRoot, {
            schemaVersion: 1,
            phase: 'pending-health',
            fromVersion: rollbackFromVersion,
            targetVersion: pending.version,
            previousRelease,
            targetRelease: pending.releaseRelative,
            attempts: 0,
            attemptPid: null,
            requestedAtMs: Date.now()
          })
          await switchOrcadCurrentRelease(installRoot, pending.releaseRelative)
        },
        { checkAlive: this.input.checkAlive }
      )

      committed = true
      this.status = { state: 'downloaded', version: pending.version, installing: true }
      const result: RemoteServerUpdateInstallResult = {
        accepted: true,
        fromVersion: this.input.install.version,
        targetVersion: pending.version,
        runtimeId
      }
      // Defer exit slightly so the JSON-RPC install acceptance flushes to the client before rpc.stop().
      setTimeout(() => {
        this.input.requestRestart()
      }, this.input.restartDelayMs ?? DEFAULT_RESTART_DELAY_MS)
      return result
    } finally {
      if (!committed) {
        this.activeOperation = null
      }
    }
  }
}
