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
 * Still behind its target: the update did not land as far as the host can tell, so Retry opens; that
 * host joins an update of the same CLI still running there instead of starting another. At or past
 * its target with a newer release offered: there is nothing of this attempt to retry, and whether its
 * updater finished cleanly stays open, so the run stays unconfirmed. Not offered: the CLI may be
 * current, missing or unreadable, and an offer whose installed version cannot be compared says no
 * more, so the outcome stays unconfirmed. None claims success.
 */
export function legacyLostReplyRun(
  run: FailedRun,
  offer: AgentCliUpdate | undefined,
  now: number
): FailedRun {
  const behind =
    !!offer &&
    (!run.targetVersion ||
      (isValidAppVersion(offer.installedVersion) &&
        compareAppVersions(offer.installedVersion, run.targetVersion) < 0))
  if (offer && behind) {
    const { unknown: _unknown, ...settled } = run
    return {
      ...settled,
      finishedAt: now,
      output: `Orca did not receive this update's result, so it may not have finished. The host now reports version ${offer.installedVersion}; ${offer.latestVersion} is available.`
    }
  }
  const output = !offer
    ? "Orca did not receive this update's result. The host no longer offers an update, but that does not confirm it finished: the CLI may be current, missing or unreadable."
    : agentCliUpdatePastFailedAttempt(run, offer)
      ? `Orca did not receive this update's result. The host now reports version ${offer.installedVersion}, which reaches this update's target, and offers a newer release, ${offer.latestVersion}. That does not confirm this update finished cleanly.`
      : `Orca did not receive this update's result, and the host reports an installed version it cannot compare (${offer.installedVersion}), so the outcome stays unconfirmed.`
  return run.output === output ? run : { ...run, finishedAt: now, output }
}
