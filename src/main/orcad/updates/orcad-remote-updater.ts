// The standalone server's updater: one host-owned controller admits check and download
// one at a time under one abort lifetime, and host shutdown joins whatever is in flight.
import { rm } from 'node:fs/promises'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import { errorMessage } from '../../../shared/errors/error-message'
import type {
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { orcadUpdateNoticePath } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import type { UpdateCheckOptions, UpdateStatus } from '../../../shared/updater/update-status-types'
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
  type OrcadRemoteUpdaterSetupOptions
} from './orcad-remote-updater-eligibility'
import {
  gcStandaloneOrcadSlots,
  stageAndPreflightOrcadRelease,
  type StagedOrcadCandidate
} from './orcad-remote-updater-staging'
import { createOwnedSlotCollector, probeOrcadSlotComplete } from './orcad-staged-slots'

// P12 turns this on together with the supervisor's cutover; until then no client is told to call here.
const ADVERTISES_CAPABILITY = false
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
  close: () => Promise<void>
}
type Operation = { kind: 'checking' | 'downloading'; settled: Promise<void> }

export async function createOrcadRemoteUpdaterController(
  options: OrcadRemoteUpdaterSetupOptions
): Promise<OrcadRemoteUpdaterController> {
  const { arch, userDataPath, installRoot } = options
  const getAppVersion = options.getAppVersion ?? defaultOrcadAppVersion
  const resolveRelease = options.resolveRelease ?? resolveOrcadReleaseTarget
  const stageRelease = options.stageRelease ?? stageAndPreflightOrcadRelease
  const gcSlots = options.gcUnpinnedSlots ?? gcStandaloneOrcadSlots
  const host = getRemoteHostPlatform(arch === 'arm64' ? 'linux-arm64' : 'linux-x64')
  const lifetime = new AbortController()
  const { signal } = lifetime
  const isSlotComplete =
    options.isSlotComplete ??
    ((remoteDir: string) => probeOrcadSlotComplete(remoteDir, host, signal))
  let status: UpdateStatus = await readInitialOrcadUpdateStatus(userDataPath)
  let checkedRelease: OrcadReleaseTarget | null = null
  /** With the release it was downloaded and verified from. */
  let stagedCandidate: (StagedOrcadCandidate & { release: OrcadReleaseTarget }) | null = null
  let operation: Operation | null = null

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
    const clear = (): void => {
      if (operation === admitted) {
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

  const runCheck = async (checkOptions?: UpdateCheckOptions): Promise<void> => {
    try {
      await rm(orcadUpdateNoticePath(userDataPath), { force: true }).catch(() => undefined)
      await assertStoreWritable()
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
        message: errorMessage(error),
        retryable: true,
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
    close: async () => {
      lifetime.abort(new Error('This server is stopping.'))
      await Promise.all([operation?.settled, collector.settled()])
    }
  }
}
