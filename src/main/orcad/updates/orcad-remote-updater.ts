// The standalone server's updater: one host-owned controller admits check, download and install
// one at a time under one abort lifetime, and host shutdown joins whatever is in flight.
import { rm } from 'node:fs/promises'
import process from 'node:process'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  assertExpectedRemoteUpdateVersion,
  type RemoteServerUpdateInstallOptions,
  type RemoteServerUpdateInstallResult,
  type RemoteServerUpdaterSnapshot,
  type RemoteServerUpdateSupport
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import {
  ORCAD_TARBALL_CORE_ARTIFACTS,
  orcadUpdateNoticePath
} from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import type { UpdateCheckOptions, UpdateStatus } from '../../../shared/updater/update-status-types'
import { createLocalOrcadHostTransport } from '../../managed-server/install/orcad-local-host-transport'
import { ORCAD_INSTALL_MODEL } from '../../managed-server/install/remote-install-model'
import { isRemoteInstallComplete } from '../../managed-server/install/remote-versioned-install'
import { configureRemoteServerUpdater } from '../../runtime/hosts/management/remote-server-updater'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { cleanupStaleOrcadStagingDirs } from './orcad-release-archive'
import {
  resolveOrcadReleaseTarget,
  stagedOrcadReleaseStands,
  type OrcadReleaseTarget
} from './orcad-release-source'
import {
  defaultOrcadAppVersion,
  probeOrcadRemoteStoreWritable,
  readInitialOrcadUpdateStatus,
  writePendingOrcadActivationIntent,
  type OrcadRemoteUpdaterSetupOptions
} from './orcad-remote-updater-eligibility'
import {
  gcStandaloneOrcadSlots,
  stageAndPreflightOrcadRelease,
  type StagedOrcadCandidate
} from './orcad-remote-updater-staging'
import { closeOrcadTerminalAdmissionForRestart } from './orcad-terminal-restart-safety'

// P12 turns this on together with the supervisor's cutover; until then no client is told to call here.
const ADVERTISES_CAPABILITY = false
const INSTALL_SHUTDOWN_DELAY_MS = 150
const SUPPORT: RemoteServerUpdateSupport = {
  installMode: 'supervised-headless-serve',
  automatic: true,
  reason: 'available'
}

/** Check and download answer in the caller's tick; their work continues under the controller. */
export type OrcadRemoteUpdaterController = {
  getSnapshot: (runtimeId: string) => RemoteServerUpdaterSnapshot
  check: (runtimeId: string, options?: UpdateCheckOptions) => RemoteServerUpdaterSnapshot
  download: (runtimeId: string) => RemoteServerUpdaterSnapshot
  install: (
    runtimeId: string,
    options?: RemoteServerUpdateInstallOptions
  ) => Promise<RemoteServerUpdateInstallResult>
  close: () => Promise<void>
}
type Operation = { kind: 'checking' | 'downloading' | 'installing'; settled: Promise<void> }

export async function createOrcadRemoteUpdaterController(
  options: OrcadRemoteUpdaterSetupOptions
): Promise<OrcadRemoteUpdaterController> {
  const { arch, userDataPath, installRoot } = options
  const getAppVersion = options.getAppVersion ?? defaultOrcadAppVersion
  const resolveRelease = options.resolveRelease ?? resolveOrcadReleaseTarget
  const stageRelease = options.stageRelease ?? stageAndPreflightOrcadRelease
  const gcSlots = options.gcUnpinnedSlots ?? gcStandaloneOrcadSlots
  const writeIntent = options.writeIntent ?? writePendingOrcadActivationIntent
  const host = getRemoteHostPlatform(arch === 'arm64' ? 'linux-arm64' : 'linux-x64')
  const lifetime = new AbortController()
  const { signal } = lifetime
  const isSlotComplete =
    options.isSlotComplete ??
    ((remoteDir: string) =>
      isRemoteInstallComplete(
        // Bound to the host's lifetime: a stop ends the probe's process group instead of waiting on it.
        createLocalOrcadHostTransport({ signal }),
        { ...ORCAD_INSTALL_MODEL, requiredArtifacts: () => [...ORCAD_TARBALL_CORE_ARTIFACTS] },
        remoteDir,
        host,
        { signal }
      ))
  let status: UpdateStatus = await readInitialOrcadUpdateStatus(userDataPath)
  let checkedRelease: OrcadReleaseTarget | null = null
  /** With the release it was downloaded and verified from. */
  let stagedCandidate: (StagedOrcadCandidate & { release: OrcadReleaseTarget }) | null = null
  let operation: Operation | null = null
  let intentAccepted = false

  // Memory only: status is polled, and a poll must cost no file or network read.
  const getSnapshot = (runtimeId: string): RemoteServerUpdaterSnapshot => ({
    appVersion: getAppVersion(),
    runtimeId,
    support: SUPPORT,
    status,
    ...(ADVERTISES_CAPABILITY ? { pinnedVersionSupported: true as const } : {})
  })

  const assertIdle = (): void => {
    if (signal.aborted) {
      throw new Error('This server is stopping. Try again once it is back.')
    }
    if (operation) {
      throw new Error('This server is already updating. Check again once it finishes.')
    }
  }
  /** Runs in the caller's tick, so two requests cannot both be admitted. */
  const own = (kind: Operation['kind'], work: Promise<unknown>): void => {
    const admitted: Operation = {
      kind,
      settled: work.then(
        () => undefined,
        () => undefined
      )
    }
    operation = admitted
    void admitted.settled.then(() => {
      // An accepted install owns the host until it exits.
      if (operation === admitted && !intentAccepted) {
        operation = null
      }
    })
  }
  const collectSuperseded = (keepSlotDirs: readonly string[]): Promise<unknown> =>
    gcSlots({ userDataPath, host, installRoot, keepSlotDirs, signal }).catch(() => undefined)
  const assertStoreWritable = async (): Promise<void> => {
    if (!(await probeOrcadRemoteStoreWritable(userDataPath, signal))) {
      throw new Error('Update storage directory is not writable.')
    }
  }

  const runCheck = async (checkOptions?: UpdateCheckOptions): Promise<void> => {
    try {
      await rm(orcadUpdateNoticePath(userDataPath), { force: true }).catch(() => undefined)
      await assertStoreWritable()
      // Nothing is staging now, so any scratch here was left by a server killed mid-download.
      await cleanupStaleOrcadStagingDirs(userDataPath, signal)
      const resolved = await resolveRelease({ arch, targetTag: checkOptions?.targetTag, signal })
      signal.throwIfAborted()
      if (
        !resolved.available ||
        compareAppVersions(resolved.release.version, getAppVersion()) <= 0
      ) {
        checkedRelease = null
        status = { state: 'not-available', userInitiated: true }
        return
      }
      // A copy: the resolver's object is not ours to trust later.
      checkedRelease = { ...resolved.release }
      const stands = await stagedOrcadReleaseStands(stagedCandidate, checkedRelease, isSlotComplete)
      signal.throwIfAborted()
      if (stagedCandidate && !stands) {
        stagedCandidate = null
        await collectSuperseded([])
      }
      status = stagedCandidate
        ? { state: 'downloaded', version: stagedCandidate.appVersion }
        : { state: 'available', version: resolved.release.version, changelog: null }
    } catch (error) {
      status = {
        state: 'error',
        message: errorMessage(error),
        retryable: true,
        userInitiated: true
      }
    }
  }

  const runDownload = async (release: OrcadReleaseTarget): Promise<void> => {
    try {
      const staged = await stageRelease({
        userDataPath,
        installRoot,
        arch,
        host,
        release,
        signal,
        downloadRelease: options.downloadRelease,
        collectTerminalCensus: options.collectTerminalCensus,
        gcUnpinnedSlots: gcSlots,
        onPercent: (percent) => {
          status = { state: 'downloading', percent, version: release.version }
        }
      })
      signal.throwIfAborted()
      stagedCandidate = { ...staged, release }
      await collectSuperseded([staged.remoteDir])
      status = { state: 'downloaded', version: staged.appVersion }
    } catch (error) {
      stagedCandidate = null
      status = {
        state: 'error',
        failurePhase: 'download',
        version: release.version,
        message: errorMessage(error),
        retryable: true
      }
    }
  }

  /** Resolves once the intent is durable; terminal admission then stays closed until this process exits. */
  const runInstall = async (
    candidate: StagedOrcadCandidate,
    fromVersion: string
  ): Promise<void> => {
    let admission: { release: () => void } | null = null
    try {
      await assertStoreWritable()
      if (!(await isSlotComplete(candidate.remoteDir))) {
        stagedCandidate = null
        throw new Error('Staged update slot is incomplete. Download the update again.')
      }
      admission = await closeOrcadTerminalAdmissionForRestart({
        targetVersion: candidate.appVersion,
        candidateDaemonProtocol: candidate.daemonProtocol,
        userDataPath,
        signal,
        collectTerminalCensus: options.collectTerminalCensus,
        listDaemonGenerations: options.listDaemonGenerations,
        leaseTerminalAdmission: options.leaseTerminalAdmission
      })
      signal.throwIfAborted()
      status = { state: 'downloaded', version: candidate.appVersion, installing: true }
      await writeIntent(
        userDataPath,
        {
          schemaVersion: 1,
          candidateVersion: candidate.fullVersion,
          candidateAppVersion: candidate.appVersion,
          buildHash: candidate.buildHash,
          fromVersion,
          requestedAt: new Date().toISOString(),
          incumbentPid: process.pid
        },
        signal
      )
      intentAccepted = true
    } catch (error) {
      admission?.release()
      status = {
        state: 'error',
        failurePhase: 'install',
        version: candidate.appVersion,
        message: errorMessage(error),
        retryable: true
      }
      throw error
    }
  }

  return {
    getSnapshot,
    check: (runtimeId, checkOptions) => {
      assertIdle()
      status = { state: 'checking', userInitiated: true }
      own('checking', runCheck(checkOptions))
      const targetTag = checkOptions?.targetTag?.trim()
      const snapshot = getSnapshot(runtimeId)
      return targetTag ? { ...snapshot, pinnedVersion: normalizeTagToVersion(targetTag) } : snapshot
    },
    download: (runtimeId) => {
      assertIdle()
      if (status.state === 'downloaded' && stagedCandidate) {
        return getSnapshot(runtimeId)
      }
      const release = checkedRelease
      if (status.state !== 'available' || !release) {
        throw new Error('remote_update_not_available')
      }
      status = { state: 'downloading', percent: 0, version: release.version }
      own('downloading', runDownload(release))
      return getSnapshot(runtimeId)
    },
    install: async (runtimeId, installOptions) => {
      assertIdle()
      const candidate = stagedCandidate
      if (
        !candidate ||
        (status.state !== 'downloaded' &&
          !(status.state === 'error' && status.failurePhase === 'install'))
      ) {
        throw new Error('remote_update_not_downloaded')
      }
      // Same tick as admission: nothing can swap the staged build between the check and the claim.
      assertExpectedRemoteUpdateVersion(
        installOptions?.expectedVersion,
        status.version,
        candidate.appVersion
      )
      const fromVersion = getAppVersion()
      const installing = runInstall(candidate, fromVersion)
      own('installing', installing)
      await installing
      const timer = setTimeout(
        () => options.getShutdownTrigger()?.('remote update'),
        options.shutdownDelayMs ?? INSTALL_SHUTDOWN_DELAY_MS
      )
      timer.unref?.()
      return { accepted: true, fromVersion, targetVersion: candidate.appVersion, runtimeId }
    },
    close: async () => {
      lifetime.abort(new Error('This server is stopping.'))
      await operation?.settled
    }
  }
}

/** Startup entry: the caller has already passed the cheap launch gate and the install classification. */
export async function configureOrcadRemoteUpdater(
  options: OrcadRemoteUpdaterSetupOptions
): Promise<void> {
  configureRemoteServerUpdater(
    await createOrcadRemoteUpdaterController(options),
    SUPPORT.installMode,
    ADVERTISES_CAPABILITY
  )
}
