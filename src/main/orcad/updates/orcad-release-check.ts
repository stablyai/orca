import { compareAppVersions, isValidAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { errorMessage } from '#shared/errors/error-message'
import { normalizeTagToVersion } from '#shared/updater/release-channel'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import { updaterCodedMessage } from '#shared/updater/updater-failure-copy'
import type {
  LinuxServerArch,
  OrcadReleaseTarget,
  resolveOrcadReleaseTarget
} from './orcad-release-source'
import type { OrcadUpdatePolicyFetch } from './orcad-release-age-policy'
import { orcadPolicyErrorStatus, resolveOrcadPolicyCheckStatus } from './orcad-update-team-policy'

export type OrcadReleaseCheckAnswer = { status: UpdateStatus; release: OrcadReleaseTarget | null }

/** Whether this server can move to `targetTag`, or to the newest stable release when none is named. Changes nothing. */
export async function answerOrcadReleaseCheck(options: {
  arch: LinuxServerArch
  targetTag: string | undefined
  currentVersion: string
  signal: AbortSignal
  fetch: OrcadUpdatePolicyFetch | undefined
  resolveRelease: typeof resolveOrcadReleaseTarget
  assertStoreWritable: () => Promise<void>
  /** The build already downloaded is still this release. */
  stagedStands: (release: OrcadReleaseTarget) => Promise<boolean>
}): Promise<OrcadReleaseCheckAnswer> {
  const { arch, targetTag, currentVersion, signal } = options
  const refusedByPolicy = (tag: string): Promise<UpdateStatus | null> =>
    resolveOrcadPolicyCheckStatus(currentVersion, tag, options.fetch, signal)
  const without = (status: UpdateStatus): OrcadReleaseCheckAnswer => ({ status, release: null })
  try {
    await options.assertStoreWritable()
    const pinRefused = targetTag ? await refusedByPolicy(targetTag) : null
    if (pinRefused) {
      return without(pinRefused)
    }
    const resolved = await options.resolveRelease({ arch, targetTag, signal })
    signal.throwIfAborted()
    if (!resolved.available) {
      return without(
        resolved.reason !== 'non-stable-latest' && isNewerPin(targetTag, currentVersion)
          ? {
              state: 'error',
              ...updaterCodedMessage('releaseNotReady'),
              retryable: true,
              userInitiated: true
            }
          : { state: 'not-available', userInitiated: true }
      )
    }
    // A copy: the resolver's object is not ours to trust later.
    const release = { ...resolved.release }
    if (compareAppVersions(release.version, currentVersion) <= 0) {
      return without({ state: 'not-available', userInitiated: true })
    }
    const latestRefused = targetTag ? null : await refusedByPolicy(release.tag)
    if (latestRefused) {
      return without(latestRefused)
    }
    const stands = await options.stagedStands(release)
    // A stop during the slot probe publishes no answer.
    signal.throwIfAborted()
    return {
      release,
      status: stands
        ? { state: 'downloaded', version: release.version }
        : { state: 'available', version: release.version, changelog: null }
    }
  } catch (error) {
    return without({
      state: 'error',
      ...orcadPolicyErrorStatus(errorMessage(error)),
      userInitiated: true
    })
  }
}

/** The newest release with no server build for this machine yet counts: saying "up to date" would be wrong. */
function isNewerPin(targetTag: string | undefined, currentVersion: string): boolean {
  if (targetTag === undefined) {
    return true
  }
  const requested = normalizeTagToVersion(targetTag)
  return (
    isValidAppVersion(requested) &&
    isValidAppVersion(currentVersion) &&
    compareAppVersions(requested, currentVersion) > 0
  )
}

/** `null`: every newer release is still held back. `undefined`: GitHub didn't answer. */
export function noAgedOrcadReleaseAnswer(aged: null | undefined): OrcadReleaseCheckAnswer {
  return {
    release: null,
    status:
      aged === null
        ? { state: 'not-available', userInitiated: true }
        : { state: 'error', ...updaterCodedMessage('updateServerUnreachable'), retryable: true }
  }
}
