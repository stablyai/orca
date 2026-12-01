import type { AgentCliUpdate } from '../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../../../shared/app-lifecycle/identity/app-version'
import {
  agentCliUpdatePastFailedAttempt,
  type AgentCliUpdateRun
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'

type FailedRun = Extract<AgentCliUpdateRun, { phase: 'failed' }>

/**
 * What a user's Check on a host that cannot verify versions makes of an update whose reply was lost.
 * A version read is never proof that the earlier updater stopped; it only tells the user where the
 * CLI stands. Still behind its target: the update did not land as far as the host can tell, so
 * Retry opens as the user's explicit choice, with output that says the earlier run may not have
 * finished. Anything else (at or past the target, current, not offered, or a version that cannot
 * be compared) keeps the run unconfirmed, so nothing claims success and nothing starts by itself.
 */
export function legacyLostReplyRun(
  run: FailedRun,
  offer: AgentCliUpdate | undefined,
  current: boolean,
  now: number
): FailedRun {
  const behind =
    !!offer &&
    (!run.targetVersion ||
      (isValidAppVersion(run.targetVersion) &&
        isValidAppVersion(offer.installedVersion) &&
        compareAppVersions(offer.installedVersion, run.targetVersion) < 0))
  if (offer && behind) {
    const { unknown: _unknown, ...settled } = run
    return {
      ...settled,
      finishedAt: now,
      output: `Orca did not receive this update's result, so it may not have finished. The host now reports version ${offer.installedVersion}; ${offer.latestVersion} is available.`
    }
  }
  const output = current
    ? "Orca did not receive this update's result. The host now reads this CLI at its latest release, but that does not confirm this update finished cleanly."
    : !offer
      ? "Orca did not receive this update's result. The host no longer offers an update, but that does not confirm it finished: the CLI may be current, missing or unreadable."
      : agentCliUpdatePastFailedAttempt(run, offer)
        ? `Orca did not receive this update's result. The host now reports version ${offer.installedVersion}, which reaches this update's target, and offers a newer release, ${offer.latestVersion}. That does not confirm this update finished cleanly.`
        : `Orca did not receive this update's result, and the host reports an installed version it cannot compare (${offer.installedVersion}), so the outcome stays unconfirmed.`
  return run.output === output ? run : { ...run, finishedAt: now, output }
}
