import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'

/** Sends per 10 s pass; 64 limited chats freed by one reset start over about 5 minutes. */
export const USAGE_LIMIT_CONTINUE_SENDS_PER_PASS = 2
/** Restarts counted at once before the next stopped chat waits. Work Orca did not restart never
 *  counts: a host busier than this would hold a stopped chat for good. */
const USAGE_LIMIT_CONTINUE_MAX_RESTARTS = 12
/** One idle reading can fall between a turn's writes; a restart is done once it stays idle this long. */
const USAGE_LIMIT_RESTART_IDLE_MS = 5000
/** A restart waiting on a person or a background task never reads idle; it stops counting here. */
const USAGE_LIMIT_RESTART_HOLD_MS = 10 * 60_000

/** `sends`: how many sends hold the slot; it frees early only when none of them acted. */
export type UsageLimitRestart = { at: number; idleSince?: number; sends?: number }

/** Sends one sweep pass has made; the fallback move and the usual continue share it. */
export type UsageLimitLaunchBudget = { sent: number }

export type UsageLimitLaunchDeps = Pick<
  UsageLimitContinueDeps,
  'agentBusy' | 'hasLiveAgent' | 'now'
>

/** Frees the restart slots of chats that finished or held theirs too long. */
export function pruneUsageLimitRestarts(
  deps: UsageLimitLaunchDeps,
  restarts: Map<string, UsageLimitRestart>,
  now: number
): void {
  for (const [id, restart] of restarts) {
    const idleSince = deps.agentBusy?.(id) ? undefined : (restart.idleSince ?? now)
    if (
      now - restart.at >= USAGE_LIMIT_RESTART_HOLD_MS ||
      (idleSince !== undefined && now - idleSince >= USAGE_LIMIT_RESTART_IDLE_MS)
    ) {
      restarts.delete(id)
    } else {
      restart.idleSince = idleSince
    }
  }
}

/** Takes one of this pass's sends and, for a chat with no live agent or one moving to another
 *  agent (`replacesAgent`), a restart slot; false leaves the chat for a later pass. */
export function takeUsageLimitLaunch(
  deps: UsageLimitLaunchDeps,
  restarts: Map<string, UsageLimitRestart>,
  budget: UsageLimitLaunchBudget,
  id: string,
  replacesAgent = false
): boolean {
  if (budget.sent >= USAGE_LIMIT_CONTINUE_SENDS_PER_PASS) {
    return false
  }
  const held = restarts.get(id)
  if (held) {
    held.sends = (held.sends ?? 1) + 1
  } else if (deps.agentBusy && (replacesAgent || !deps.hasLiveAgent?.(id))) {
    if (restarts.size >= USAGE_LIMIT_CONTINUE_MAX_RESTARTS) {
      return false
    }
    // Taken before the send: acceptance can precede delivery.
    restarts.set(id, { at: deps.now(), sends: 1 })
  }
  budget.sent += 1
  return true
}

/** Takes a launch as takeUsageLimitLaunch does; the release gives back the send and any restart
 *  slot it took, for a send that did not act. Null when no launch is free. */
export function reserveUsageLimitLaunch(
  ...args: Parameters<typeof takeUsageLimitLaunch>
): (() => void) | null {
  const [, restarts, budget, id] = args
  if (!takeUsageLimitLaunch(...args)) {
    return null
  }
  const slot = restarts.get(id)
  return () => {
    budget.sent -= 1
    if (!slot) {
      return
    }
    slot.sends = (slot.sends ?? 1) - 1
    // A slot pruned and taken again since is another send's.
    if (slot.sends <= 0 && restarts.get(id) === slot) {
      restarts.delete(id)
    }
  }
}
