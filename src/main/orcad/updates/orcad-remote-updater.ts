import { chatMoveInstallHeld } from '../../updater/lifecycle/chat-move-install-hold'
// The standalone server's updater: one host-owned controller admits check, download and install
// one at a time under one abort lifetime, and host shutdown joins whatever is in flight.
import { rm } from 'node:fs/promises'
import process from 'node:process'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  assertExpectedRemoteUpdateVersion,
  type RemoteServerUpdaterSnapshot,
  type RemoteServerUpdateSupport
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { orcadUpdateNoticePath } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import { updaterCodedMessage } from '#shared/updater/updater-failure-copy'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { configureRemoteServerUpdater } from '../../runtime/hosts/management/remote-server-updater'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  resolveOrcadReleaseTarget,
  stagedOrcadReleaseStands,
  type OrcadReleaseTarget
} from './orcad-release-source'
import {
  defaultOrcadAppVersion,
  probeOrcadRemoteStoreWritable,
  readInitialOrcadUpdateStatus,
  requireOrcadUpdatePin,
  writePendingOrcadActivationIntent,
  type OrcadRemoteUpdaterController,
  type OrcadRemoteUpdaterSetupOptions
} from './orcad-remote-updater-eligibility'
import {
  stageAndPreflightOrcadRelease,
  type StagedOrcadCandidate
} from './orcad-remote-updater-staging'
import { gcStandaloneOrcadSlots } from './orcad-standalone-slot-gc'
import { createOwnedSlotCollector, probeOrcadSlotComplete } from './orcad-staged-slots'
import { closeOrcadTerminalAdmissionForRestart } from './orcad-terminal-restart-safety'
import {
  assertOrcadInstallAllowed,
  assertOrcadPinnedVersionAllowed,
  orcadPolicyErrorStatus,
  orcadRemoteUpdateSupport,
  resolveOrcadPolicyCheckStatus,
  watchOrcadEmergencyFloor
} from './orcad-update-team-policy'

const ADVERTISES_CAPABILITY = true
const INSTALL_SHUTDOWN_DELAY_MS = 150
const SUPPORT: RemoteServerUpdateSupport = {
  installMode: 'supervised-headless-serve',
  automatic: true,
  reason: 'available'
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
    ((remoteDir: string) => probeOrcadSlotComplete(remoteDir, host, signal))
  let status: UpdateStatus = await readInitialOrcadUpdateStatus(userDataPath)
  // A manual install that reached the requested version leaves no failure to report.
  if (
    status.state === 'error' &&
    status.version &&
    compareAppVersions(getAppVersion(), status.version) >= 0
  ) {
    status = { state: 'idle' }
  }
  let checkedRelease: OrcadReleaseTarget | null = null
  /** With the release it was downloaded and verified from. */
  let stagedCandidate: (StagedOrcadCandidate & { release: OrcadReleaseTarget }) | null = null
  let operation: Operation | null = null
  let intentAccepted = false

  // Memory only: status is polled, and a poll must cost no file or network read.
  const getSnapshot = (runtimeId: string): RemoteServerUpdaterSnapshot => {
    const appVersion = getAppVersion()
    return {
      appVersion,
      runtimeId,
      support: orcadRemoteUpdateSupport(appVersion, SUPPORT),
      status,
      ...(ADVERTISES_CAPABILITY ? { pinnedVersionSupported: true as const } : {})
    }
  }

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
    const clear = (): void => {
      // An accepted install owns the host until it exits.
      if (operation === admitted && !intentAccepted) {
        operation = null
      }
    }
    const admitted: Operation = { kind, settled: work.then(clear, clear) }
    operation = admitted
  }
  const collector = createOwnedSlotCollector(() => {
    const keepSlotDirs = stagedCandidate ? [stagedCandidate.remoteDir] : []
    return gcSlots({ userDataPath, host, installRoot, keepSlotDirs, signal })
  }, signal)
  const assertStoreWritable = async (): Promise<void> => {
    if (!(await probeOrcadRemoteStoreWritable(userDataPath, signal))) {
      throw new Error('Update storage directory is not writable.')
    }
  }

  const runCheck = async (targetTag: string): Promise<void> => {
    try {
      await rm(orcadUpdateNoticePath(userDataPath), { force: true }).catch(() => undefined)
      await assertStoreWritable()
      const policyStatus = await resolveOrcadPolicyCheckStatus(
        getAppVersion(),
        targetTag,
        options.fetch,
        signal
      )
      if (policyStatus) {
        checkedRelease = null
        status = policyStatus
        return
      }
      const resolved = await resolveRelease({ arch, targetTag, signal })
      signal.throwIfAborted()
      const currentVersion = getAppVersion()
      if (!resolved.available) {
        checkedRelease = null
        const requestedVersion = normalizeTagToVersion(targetTag)
        if (
          (resolved.reason === 'not-published' || resolved.reason === 'asset-missing') &&
          isValidAppVersion(requestedVersion) &&
          isValidAppVersion(currentVersion) &&
          compareAppVersions(requestedVersion, currentVersion) > 0
        ) {
          status = {
            state: 'error',
            ...updaterCodedMessage('releaseNotReady'),
            retryable: true,
            userInitiated: true
          }
          return
        }
        status = { state: 'not-available', userInitiated: true }
        return
      }
      if (compareAppVersions(resolved.release.version, currentVersion) <= 0) {
        checkedRelease = null
        status = { state: 'not-available', userInitiated: true }
        return
      }
      // A copy: the resolver's object is not ours to trust later.
      checkedRelease = { ...resolved.release }
      const stands = await stagedOrcadReleaseStands(stagedCandidate, checkedRelease, isSlotComplete)
      // A stop during the slot probe publishes no answer.
      signal.throwIfAborted()
      if (stagedCandidate && !stands) {
        stagedCandidate = null
        status = { state: 'available', version: checkedRelease.version, changelog: null }
        collector.schedule()
      } else {
        status = stagedCandidate
          ? { state: 'downloaded', version: stagedCandidate.appVersion }
          : { state: 'available', version: checkedRelease.version, changelog: null }
      }
    } catch (error) {
      status = {
        state: 'error',
        ...orcadPolicyErrorStatus(errorMessage(error)),
        userInitiated: true
      }
    }
  }

  const runDownload = async (release: OrcadReleaseTarget): Promise<void> => {
    try {
      await collector.pauseForStaging()
      signal.throwIfAborted()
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
      status = { state: 'downloaded', version: staged.appVersion }
      collector.schedule()
    } catch (error) {
      stagedCandidate = null
      status = {
        state: 'error',
        failurePhase: 'download',
        version: release.version,
        message: errorMessage(error),
        retryable: true
      }
    } finally {
      collector.resumeAfterStaging()
    }
  }

  /** Resolves once the intent is durable; terminal admission then stays closed until this process exits. */
  const runInstall = async (
    candidate: StagedOrcadCandidate,
    fromVersion: string
  ): Promise<void> => {
    let admission: { release: () => void } | null = null
    try {
      await assertOrcadInstallAllowed(fromVersion, candidate.appVersion, options.fetch, signal)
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
        listDaemonGenerations: options.listDaemonGenerations
      })
      signal.throwIfAborted()
      if (chatMoveInstallHeld()) {
        throw new Error('remote_update_busy')
      }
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
        ...orcadPolicyErrorStatus(errorMessage(error))
      }
      throw error
    }
  }

  const stopEmergencyFloorWatcher = watchOrcadEmergencyFloor()

  return {
    getSnapshot,
    check: (runtimeId, checkOptions) => {
      const targetTag = requireOrcadUpdatePin(checkOptions?.targetTag)
      assertIdle()
      assertOrcadPinnedVersionAllowed(getAppVersion(), targetTag)
      status = { state: 'checking', userInitiated: true }
      own('checking', runCheck(targetTag))
      return { ...getSnapshot(runtimeId), pinnedVersion: normalizeTagToVersion(targetTag) }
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
      const expectedVersion = requireOrcadUpdatePin(installOptions?.expectedVersion)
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
      assertExpectedRemoteUpdateVersion(expectedVersion, status.version, candidate.appVersion)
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
      stopEmergencyFloorWatcher()
      lifetime.abort(new Error('This server is stopping.'))
      await Promise.all([operation?.settled, collector.settled()])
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
