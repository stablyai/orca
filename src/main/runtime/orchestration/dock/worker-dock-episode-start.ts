import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { agentBackgroundWait } from '../../../../shared/agent-status/lifecycle/agent-background-wait'
import { isLocalHookConnectionId } from '../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'

export type BackgroundWait = ReturnType<typeof agentBackgroundWait>

/** The previous dock activity fields an episode start is dated against. */
export type EpisodePrevious = {
  state: string
  changedAt: number
  episodeStart?: number | null
}

const finiteTimestamp = (value: number | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null

/** Dates the episode from its evidence start; only structured rows date a monitoring mode change. */
export function statusEpisodeStart(
  status: AgentStatusIpcPayload,
  wait: BackgroundWait,
  previous: EpisodePrevious | undefined
): number | null {
  if (status.state === 'working') {
    const rawStart = finiteTimestamp(status.stateStartedAt)
    if (!wait) {
      // Some providers announce another turn inside one continuous working state (e.g. Antigravity
      // PreInvocation). That keeps the working-state start rather than restarting the dock episode.
      if (
        previous?.state === 'running' &&
        rawStart !== null &&
        previous.episodeStart === rawStart
      ) {
        return rawStart
      }
      return finiteTimestamp(status.turnStartedAt) ?? rawStart
    }
    return status.structuredHost ? rawStart : null
  }
  return finiteTimestamp(status.stateStartedAt)
}

/** Another host's relay clock cannot date this one's age or order; keep the read time then. */
export function statusEpisodeChangedAt(
  status: AgentStatusIpcPayload | undefined,
  start: number | null,
  now: number,
  previous: EpisodePrevious | undefined
): number {
  if (!status || start === null || !isLocalHookConnectionId(status.connectionId)) {
    return now
  }
  const resolved = Math.min(start, now)
  // An unchanged raw start on a visible transition cannot date the new episode before the row it replaces.
  return previous && resolved < previous.changedAt ? now : resolved
}
