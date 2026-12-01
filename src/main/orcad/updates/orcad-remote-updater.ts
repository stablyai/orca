import { rm } from 'node:fs/promises'
import process from 'node:process'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import { errorMessage } from '../../../shared/errors/error-message'
import type {
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { UpdateCheckOptions, UpdateStatus } from '../../../shared/updater/update-status-types'
import {
  ORCAD_TARBALL_CORE_ARTIFACTS,
  orcadUpdateNoticePath
} from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { createLocalOrcadHostTransport } from '../../managed-server/install/orcad-local-host-transport'
import { ORCAD_INSTALL_MODEL } from '../../managed-server/install/remote-install-model'
import { isRemoteInstallComplete } from '../../managed-server/install/remote-versioned-install'
import { configureRemoteServerUpdater } from '../../runtime/hosts/management/remote-server-updater'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadShutdownTrigger } from '../host-lifecycle/orcad-lifecycle'
import type { downloadAndExtractOrcadRelease } from './orcad-release-archive'
import { resolveOrcadReleaseTarget, type OrcadReleaseTarget } from './orcad-release-source'
import {
  asLinuxServerArch,
  detectStandaloneOrcadInstall,
  notifySupervisorOrcadReady,
  probeOrcadRemoteStoreWritable,
  readInitialFailureStatus,
  writePendingActivationIntent
} from './orcad-remote-updater-eligibility'
import {
  stageAndPreflightOrcadRelease,
  type StagedOrcadCandidate
} from './orcad-remote-updater-staging'

export { detectStandaloneOrcadInstall, notifySupervisorOrcadReady, probeOrcadRemoteStoreWritable }

const INSTALL_SHUTDOWN_DELAY_MS = 150

export type OrcadRemoteUpdaterSetupOptions = {
  userDataPath: string
  installRoot: string
  supervised: boolean
  managedActivationRoot: boolean
  appImagePath: boolean
  getShutdownTrigger: () => OrcadShutdownTrigger | null
  platform?: NodeJS.Platform
  arch?: string
  getAppVersion?: () => string
  resolveRelease?: typeof resolveOrcadReleaseTarget
  downloadRelease?: typeof downloadAndExtractOrcadRelease
}

function defaultAppVersion(): string {
  return process.env.ORCA_APP_VERSION ?? process.env.ORCA_VERSION ?? '0.0.0-orcad'
}

export async function createOrcadRemoteUpdaterController(
  options: OrcadRemoteUpdaterSetupOptions
): Promise<{
  advertisesCapability: boolean
  support: RemoteServerUpdateSupport
  adapter: Parameters<typeof configureRemoteServerUpdater>[0]
}> {
  const platform = options.platform ?? process.platform
  const arch = asLinuxServerArch(platform, options.arch ?? process.arch)
  const getAppVersion = options.getAppVersion ?? defaultAppVersion
  const resolveRelease = options.resolveRelease ?? resolveOrcadReleaseTarget

  const eligible =
    arch !== null &&
    options.supervised &&
    !options.managedActivationRoot &&
    !options.appImagePath &&
    (await detectStandaloneOrcadInstall(options.installRoot, options.userDataPath)) &&
    (await probeOrcadRemoteStoreWritable(options.userDataPath))

  if (!eligible || arch === null) {
    const manualSupport: RemoteServerUpdateSupport = {
      installMode: 'unsupported-headless-serve',
      automatic: false,
      reason: 'manual-service-update-required'
    }
    return {
      advertisesCapability: false,
      support: manualSupport,
      adapter: {
        getSnapshot: (runtimeId): RemoteServerUpdaterSnapshot => ({
          appVersion: getAppVersion(),
          runtimeId,
          support: manualSupport,
          status: { state: 'idle' }
        }),
        check: () => {
          throw new Error('remote_update_manual_required')
        },
        download: () => {
          throw new Error('remote_update_manual_required')
        },
        install: () => {
          throw new Error('remote_update_manual_required')
        }
      }
    }
  }

  const support: RemoteServerUpdateSupport = {
    installMode: 'supervised-headless-serve',
    automatic: true,
    reason: 'available'
  }
  const host = getRemoteHostPlatform(arch === 'arm64' ? 'linux-arm64' : 'linux-x64')
  const tarballInstallModel = {
    ...ORCAD_INSTALL_MODEL,
    requiredArtifacts: () => [...ORCAD_TARBALL_CORE_ARTIFACTS]
  }

  let status: UpdateStatus = await readInitialFailureStatus(options.userDataPath)
  let checkedRelease: OrcadReleaseTarget | null = null
  let stagedCandidate: StagedOrcadCandidate | null = null
  let activeOperation: 'checking' | 'downloading' | 'installing' | null = null
  let operationGeneration = 0

  const getSnapshot = (runtimeId: string): RemoteServerUpdaterSnapshot => ({
    appVersion: getAppVersion(),
    runtimeId,
    support,
    status
  })

  const assertIdle = (): void => {
    if (activeOperation !== null) {
      throw new Error('This server is already updating. Check again once it finishes.')
    }
  }

  const runCheck = async (generation: number, checkOptions?: UpdateCheckOptions): Promise<void> => {
    try {
      await rm(orcadUpdateNoticePath(options.userDataPath), { force: true }).catch(() => undefined)
      if (!(await probeOrcadRemoteStoreWritable(options.userDataPath))) {
        throw new Error('Update storage directory is not writable.')
      }
      const resolved = await resolveRelease({ arch, targetTag: checkOptions?.targetTag })
      if (generation !== operationGeneration) {
        return
      }
      if (
        !resolved.available ||
        compareAppVersions(resolved.release.version, getAppVersion()) <= 0
      ) {
        checkedRelease = null
        status = { state: 'not-available', userInitiated: true }
        return
      }
      checkedRelease = resolved.release
      if (stagedCandidate && stagedCandidate.appVersion !== resolved.release.version) {
        stagedCandidate = null
      }
      status = { state: 'available', version: resolved.release.version, changelog: null }
    } catch (error) {
      if (generation === operationGeneration) {
        status = {
          state: 'error',
          message: errorMessage(error),
          retryable: true,
          userInitiated: true
        }
      }
    } finally {
      if (generation === operationGeneration && activeOperation === 'checking') {
        activeOperation = null
      }
    }
  }

  const runDownload = async (generation: number, release: OrcadReleaseTarget): Promise<void> => {
    try {
      const staged = await stageAndPreflightOrcadRelease({
        userDataPath: options.userDataPath,
        arch,
        host,
        release,
        downloadRelease: options.downloadRelease,
        onPercent: (percent) => {
          if (generation === operationGeneration && activeOperation === 'downloading') {
            status = { state: 'downloading', percent, version: release.version }
          }
        }
      })
      if (generation === operationGeneration) {
        stagedCandidate = staged
        status = { state: 'downloaded', version: staged.appVersion }
      }
    } catch (error) {
      if (generation === operationGeneration) {
        stagedCandidate = null
        status = {
          state: 'error',
          failurePhase: 'download',
          version: release.version,
          message: errorMessage(error),
          retryable: true
        }
      }
    } finally {
      if (generation === operationGeneration && activeOperation === 'downloading') {
        activeOperation = null
      }
    }
  }

  return {
    advertisesCapability: true,
    support,
    adapter: {
      getSnapshot,
      check: (runtimeId, checkOptions) => {
        assertIdle()
        activeOperation = 'checking'
        const generation = ++operationGeneration
        status = { state: 'checking', userInitiated: true }
        void runCheck(generation, checkOptions)
        return getSnapshot(runtimeId)
      },
      download: (runtimeId) => {
        assertIdle()
        if (status.state === 'downloaded' && stagedCandidate) {
          return getSnapshot(runtimeId)
        }
        if (status.state !== 'available' || !checkedRelease) {
          throw new Error('remote_update_not_available')
        }
        const release = checkedRelease
        activeOperation = 'downloading'
        const generation = ++operationGeneration
        status = { state: 'downloading', percent: 0, version: release.version }
        void runDownload(generation, release)
        return getSnapshot(runtimeId)
      },
      install: async (runtimeId): Promise<RemoteServerUpdateInstallResult> => {
        assertIdle()
        if (status.state !== 'downloaded' || !stagedCandidate) {
          throw new Error('remote_update_not_downloaded')
        }
        if (!(await probeOrcadRemoteStoreWritable(options.userDataPath))) {
          throw new Error('Update storage directory is not writable.')
        }
        const candidate = stagedCandidate
        const complete = await isRemoteInstallComplete(
          createLocalOrcadHostTransport(),
          tarballInstallModel,
          candidate.remoteDir,
          host
        )
        if (!complete) {
          stagedCandidate = null
          status = {
            state: 'error',
            failurePhase: 'install',
            version: candidate.appVersion,
            message: 'Staged update slot is incomplete. Download the update again.',
            retryable: true
          }
          throw new Error('remote_update_not_downloaded')
        }
        const fromVersion = getAppVersion()
        activeOperation = 'installing'
        status = { state: 'downloaded', version: candidate.appVersion, installing: true }
        try {
          await writePendingActivationIntent(options.userDataPath, {
            schemaVersion: 1,
            candidateVersion: candidate.fullVersion,
            candidateAppVersion: candidate.appVersion,
            buildHash: candidate.buildHash,
            fromVersion,
            requestedAt: new Date().toISOString(),
            incumbentPid: process.pid
          })
        } catch (error) {
          activeOperation = null
          status = {
            state: 'error',
            failurePhase: 'install',
            version: candidate.appVersion,
            message: errorMessage(error),
            retryable: true
          }
          throw error
        }
        const timer = setTimeout(() => {
          options.getShutdownTrigger()?.('remote update')
        }, INSTALL_SHUTDOWN_DELAY_MS)
        timer.unref?.()
        return { accepted: true, fromVersion, targetVersion: candidate.appVersion, runtimeId }
      }
    }
  }
}

export async function configureOrcadRemoteUpdater(
  options: OrcadRemoteUpdaterSetupOptions
): Promise<boolean> {
  const controller = await createOrcadRemoteUpdaterController(options)
  configureRemoteServerUpdater(
    controller.adapter,
    controller.support.installMode,
    controller.advertisesCapability
  )
  return controller.advertisesCapability
}
