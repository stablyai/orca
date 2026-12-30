import { updateDelayDaysToMs } from '#shared/updater/update-delay'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import { errorMessage } from '#shared/errors/error-message'
import type { RemoteServerUpdateScheduleHost } from '../../runtime/hosts/management/remote-server-updater'
import type { OrcadReleaseTarget } from './orcad-release-source'
import type { StagedOrcadCandidate } from './orcad-remote-updater-staging'

/** `none`: nothing to do until the next check. `held`: wait for the server to be quiet. */
export type OrcadAutomaticInstallStep = 'none' | 'held' | 'failed'

/** Downloads the offered release and restarts onto it once nobody would notice; one step per call. */
export function createOrcadAutomaticInstall(options: {
  host: RemoteServerUpdateScheduleHost
  /** A version that already failed here and was rolled back; only a person tries it again. */
  failedVersion: string | null
  isOperating: () => boolean
  getStatus: () => UpdateStatus
  setStatus: (status: UpdateStatus) => void
  getOffered: () => OrcadReleaseTarget | null
  getStaged: () => StagedOrcadCandidate | null
  publishedAtMs: (tag: string) => Promise<number | null>
  download: (release: OrcadReleaseTarget) => Promise<void>
  install: (candidate: StagedOrcadCandidate, isStillQuiet: () => boolean) => Promise<void>
}): () => Promise<OrcadAutomaticInstallStep> {
  const { host, failedVersion } = options
  let quietBefore = false

  const isOldEnough = async (release: OrcadReleaseTarget): Promise<boolean> => {
    const delayMs = updateDelayDaysToMs(host.delayDays())
    if (delayMs === 0) {
      return true
    }
    const publishedAtMs = await options.publishedAtMs(release.tag)
    return publishedAtMs !== null && Date.now() - publishedAtMs >= delayMs
  }

  return async () => {
    if (!host.installsEnabled()) {
      quietBefore = false
      return 'none'
    }
    if (options.isOperating()) {
      return 'held'
    }
    const release = options.getOffered()
    if (options.getStatus().state === 'available' && release) {
      if (release.version === failedVersion || !(await isOldEnough(release))) {
        return 'none'
      }
      // A client may have started its own while the release date was read.
      if (options.isOperating() || options.getOffered() !== release) {
        return 'held'
      }
      await options.download(release)
      if (!options.getStaged()) {
        // Nobody asked for this download, so clients keep seeing the offer rather than its failure.
        options.setStatus({ state: 'available', version: release.version, changelog: null })
        return 'failed'
      }
    }
    const candidate = options.getStaged()
    if (!candidate || options.getStatus().state !== 'downloaded') {
      return 'none'
    }
    const quiet = await host.isQuiet()
    if (!quiet || !quietBefore) {
      quietBefore = quiet
      return 'held'
    }
    if (options.isOperating() || options.getStaged() !== candidate || !host.installsEnabled()) {
      return 'held'
    }
    quietBefore = false
    try {
      console.warn(`[orcad] Nothing is running; restarting to update to ${candidate.appVersion}`)
      await options.install(candidate, () => !host.hasWork())
      return 'none'
    } catch (error) {
      console.warn('[orcad] Could not install the update by itself:', errorMessage(error))
      if (options.getStaged() === candidate) {
        options.setStatus({ state: 'downloaded', version: candidate.appVersion })
      }
      return 'failed'
    }
  }
}
