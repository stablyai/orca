import { UpdaterFailureError, waitsForChatMove } from '#shared/updater/updater-failure-copy'
import {
  chatMoveInstallHeld,
  onChatMoveInstallFree
} from '../../updater/lifecycle/chat-move-install-hold'
// The standalone server's updater: one host-owned controller admits check, download and install
// one at a time under one abort lifetime, and host shutdown joins whatever is in flight.
import { rm } from 'node:fs/promises'
import process from 'node:process'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import { errorMessage } from '#shared/errors/error-message'
import {
  assertExpectedRemoteUpdateVersion,
  type RemoteServerUpdaterSnapshot,
  type RemoteServerUpdateSupport
} from '#shared/remote-runtime/host-catalog/remote-server-update'
import { orcadUpdateNoticePath } from '#shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { normalizeTagToVersion } from '#shared/updater/release-channel'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import { configureRemoteServerUpdater } from '../../runtime/hosts/management/remote-server-updater'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  answerOrcadReleaseCheck,
  answerNewestOrcadReleaseCheck,
  type OrcadReleaseCheckAnswer
} from './orcad-release-check'
import {
  fetchNewestAgedOrcadRelease,
  fetchOrcadReleasePublishedAtMs
} from './orcad-release-age-policy'
import {
  resolveOrcadReleaseTarget,
  stagedOrcadReleaseStands,
  type OrcadReleaseTarget
} from './orcad-release-source'
import {
  defaultOrcadAppVersion,
  probeOrcadRemoteStoreWritable,
  readInitialOrcadUpdateStatus,
  rememberFailedOrcadVersion,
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
import {
  createOrcadSelfUpdate,
  type OrcadSelfUpdatePorts,
  type OrcadStagedRelease
} from './orcad-self-update'
import { closeOrcadTerminalAdmissionForRestart } from './orcad-terminal-restart-safety'
import { runOrcadUpdateSchedule } from './orcad-update-schedule'
import {
  assertOrcadInstallAllowed,
  assertOrcadPinnedVersionAllowed,
  orcadPolicyErrorStatus,
  orcadRemoteUpdateSupport,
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
  const failedVersions = await rememberFailedOrcadVersion(userDataPath, status)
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
  let stagedCandidate: OrcadStagedRelease | null = null
  let operation: Operation | null = null
  let intentAccepted = false

  const support: RemoteServerUpdateSupport = { ...SUPPORT, distribution: { kind: 'server', arch } }

  // Memory only: status is polled, and a poll must cost no file or network read.
  const getSnapshot = (runtimeId: string): RemoteServerUpdaterSnapshot => {
    const appVersion = getAppVersion()
    return {
      appVersion,
      runtimeId,
      support: orcadRemoteUpdateSupport(appVersion, support),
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

  const answerCheck = (targetTag: string | undefined): Promise<OrcadReleaseCheckAnswer> =>
    answerOrcadReleaseCheck({
      arch,
      targetTag,
      currentVersion: getAppVersion(),
      signal,
      fetch: options.fetch,
      resolveRelease,
      assertStoreWritable,
      stagedStands: (release) => stagedOrcadReleaseStands(stagedCandidate, release, isSlotComplete)
    })
  const showCheckAnswer = (answer: OrcadReleaseCheckAnswer): void => {
    checkedRelease = answer.release
    if (stagedCandidate && answer.status.state === 'available') {
      stagedCandidate = null
      collector.schedule()
    }
    status = answer.status
  }

  const runCheck = async (targetTag: string | undefined): Promise<void> => {
    await rm(orcadUpdateNoticePath(userDataPath), { force: true }).catch(() => undefined)
    showCheckAnswer(await answerCheck(targetTag))
  }

  let schedule: Promise<void> | null = null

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
        ...orcadPolicyErrorStatus(errorMessage(error))
      }
    } finally {
      collector.resumeAfterStaging()
    }
  }

  /** Resolves once the intent is durable; terminal admission then stays closed until this process exits. */
  const runInstall = async (
    candidate: StagedOrcadCandidate,
    fromVersion: string,
    isStillQuiet?: () => Promise<boolean>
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
      if (isStillQuiet && !(await isStillQuiet())) {
        throw new Error('Something started running on this server.')
      }
      if (chatMoveInstallHeld()) {
        throw new UpdaterFailureError('chatMoveInstallHeld')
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
        ...(error instanceof UpdaterFailureError
          ? { ...error.data, retryable: true }
          : orcadPolicyErrorStatus(errorMessage(error)))
      }
      throw error
    }
  }

  const startDownload = (release: OrcadReleaseTarget): Promise<void> => {
    status = { state: 'downloading', percent: 0, version: release.version }
    const downloading = runDownload(release)
    own('downloading', downloading)
    return downloading
  }
  const installAndStop = async (
    candidate: StagedOrcadCandidate,
    isStillQuiet?: () => Promise<boolean>
  ): Promise<void> => {
    const installing = runInstall(candidate, getAppVersion(), isStillQuiet)
    own('installing', installing)
    await installing
    const timer = setTimeout(
      () => options.getShutdownTrigger()?.('remote update'),
      options.shutdownDelayMs ?? INSTALL_SHUTDOWN_DELAY_MS
    )
    timer.unref?.()
  }

  const selfUpdatePorts: OrcadSelfUpdatePorts = {
    isOperating: () => operation !== null || signal.aborted,
    getStatus: () => status,
    setStatus: (next) => {
      status = next
    },
    getOffered: () => checkedRelease,
    getStaged: () => stagedCandidate,
    checkNewest: (delayMs) =>
      answerNewestOrcadReleaseCheck(delayMs, answerCheck, (ms) =>
        fetchNewestAgedOrcadRelease(ms, options.fetch ?? fetch, signal)
      ),
    showCheckAnswer,
    publishedAtMs: (tag) => fetchOrcadReleasePublishedAtMs(tag, options.fetch ?? fetch, signal),
    download: startDownload,
    install: installAndStop
  }

  const stopEmergencyFloorWatcher = watchOrcadEmergencyFloor()
  const stopHoldWatcher = onChatMoveInstallFree(() => {
    if (status.state === 'error' && waitsForChatMove(status) && stagedCandidate) {
      status = { state: 'downloaded', version: stagedCandidate.appVersion }
    }
  })

  return {
    getSnapshot,
    check: (runtimeId, checkOptions) => {
      // A phone names no version: it asks for the newest one.
      const targetTag = checkOptions?.targetTag?.trim() || undefined
      assertIdle()
      if (targetTag) {
        assertOrcadPinnedVersionAllowed(getAppVersion(), targetTag)
      }
      status = { state: 'checking', userInitiated: true }
      own('checking', runCheck(targetTag))
      return {
        ...getSnapshot(runtimeId),
        ...(targetTag ? { pinnedVersion: normalizeTagToVersion(targetTag) } : {})
      }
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
      void startDownload(release)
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
      await installAndStop(candidate)
      return { accepted: true, fromVersion, targetVersion: candidate.appVersion, runtimeId }
    },
    startSchedule: (scheduleHost) => {
      schedule ??= runOrcadUpdateSchedule({
        ...createOrcadSelfUpdate(scheduleHost, selfUpdatePorts, failedVersions),
        checksEnabled: scheduleHost.checksEnabled,
        signal
      })
    },
    close: async () => {
      stopEmergencyFloorWatcher()
      stopHoldWatcher()
      lifetime.abort(new Error('This server is stopping.'))
      await Promise.all([operation?.settled, collector.settled(), schedule])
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
