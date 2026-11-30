import type { AgentCliUpdate } from '../../../../../shared/agent-launch/installation/agent-cli-update'
import type { AgentCliUpdateRun } from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'

type FailedRun = Extract<AgentCliUpdateRun, { phase: 'failed' }>

/**
 * What a user's Check on a host that cannot verify versions makes of an update whose reply was lost.
 * Still offered: the update did not land as far as the host can tell, so Retry opens; that host joins
 * an update of the same CLI still running there instead of starting another. Not offered: the CLI may
 * be current, missing or unreadable, so the outcome stays unconfirmed. Neither claims success.
 */
export function legacyLostReplyRun(
  run: FailedRun,
  offer: AgentCliUpdate | undefined,
  now: number
): FailedRun {
  if (offer) {
    const { unknown: _unknown, ...settled } = run
    return {
      ...settled,
      finishedAt: now,
      output: `Orca did not receive this update's result, so it may not have finished. The host now reports version ${offer.installedVersion}; ${offer.latestVersion} is available.`
    }
  }
  const output =
    "Orca did not receive this update's result. The host no longer offers an update, but that does not confirm it finished: the CLI may be current, missing or unreadable."
  return run.output === output ? run : { ...run, finishedAt: now, output }
}
