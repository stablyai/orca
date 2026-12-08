import {
  WORKER_ACCOUNT_SELECTED,
  WORKER_ACCOUNT_SPREAD
} from '../../../../shared/orchestration/worker-accounts/worker-account-grant'

/** One saved account as the coordinator sees it when it hands out work. */
export type WorkerAccountCandidate = {
  accountId: string
  /** The coordinator's own selected account for this agent. */
  selected: boolean
  /** Another worker holds it alone (a Codex lease), so it cannot be handed out now. */
  heldElsewhere: boolean
  /** Highest used percent across its windows; null when there is no reading yet. */
  usedPercent: number | null
  /** Undefined: has usage; a number or null (unknown reset): used up until then. */
  exhaustedUntil?: number | null
}

export type WorkerAccountPick =
  | { kind: 'account'; accountId: string; exhaustedUntil?: number | null }
  /** The coordinator runs on System default: the worker keeps its own host's account. */
  | { kind: 'host-default' }
  | { kind: 'refused'; reason: string }

function isExhausted(candidate: WorkerAccountCandidate, now: number): boolean {
  const until = candidate.exhaustedUntil
  return until === null || (until !== undefined && until > now)
}

/** Earliest known reset first; an unknown reset sorts last. */
function byReset(a: WorkerAccountCandidate, b: WorkerAccountCandidate): number {
  return (a.exhaustedUntil ?? Infinity) - (b.exhaustedUntil ?? Infinity)
}

/** Most usage left first; the coordinator's own account wins a tie, then the id, so picks repeat. */
function byHeadroom(a: WorkerAccountCandidate, b: WorkerAccountCandidate): number {
  const used = (a.usedPercent ?? 50) - (b.usedPercent ?? 50)
  if (used !== 0) {
    return used
  }
  if (a.selected !== b.selected) {
    return a.selected ? -1 : 1
  }
  return a.accountId.localeCompare(b.accountId)
}

/**
 * `--account <id|selected|spread>` for one start. `spread` takes the account with the most usage
 * left; when every account is used up it takes the one that resets first, and the worker waits.
 */
export function pickWorkerAccount(
  request: string | undefined,
  candidates: readonly WorkerAccountCandidate[],
  now: number = Date.now()
): WorkerAccountPick {
  const choice = request ?? WORKER_ACCOUNT_SELECTED
  if (choice === WORKER_ACCOUNT_SELECTED) {
    const selected = candidates.find((candidate) => candidate.selected)
    if (!selected) {
      return { kind: 'host-default' }
    }
    return selected.heldElsewhere
      ? { kind: 'refused', reason: 'The selected account is held by another worker.' }
      : toPick(selected)
  }
  if (choice === WORKER_ACCOUNT_SPREAD) {
    const free = candidates.filter((candidate) => !candidate.heldElsewhere)
    if (free.length === 0) {
      return { kind: 'refused', reason: 'Every saved account is held by another worker.' }
    }
    const withUsage = free.filter((candidate) => !isExhausted(candidate, now))
    const best = withUsage.length > 0 ? withUsage.sort(byHeadroom)[0] : free.sort(byReset)[0]
    return toPick(best)
  }
  const named = candidates.find((candidate) => candidate.accountId === choice)
  if (!named) {
    return { kind: 'refused', reason: `No saved account ${choice} for this agent.` }
  }
  return named.heldElsewhere
    ? { kind: 'refused', reason: `Account ${choice} is held by another worker.` }
    : toPick(named)
}

function toPick(candidate: WorkerAccountCandidate): WorkerAccountPick {
  return candidate.exhaustedUntil === undefined
    ? { kind: 'account', accountId: candidate.accountId }
    : { kind: 'account', accountId: candidate.accountId, exhaustedUntil: candidate.exhaustedUntil }
}
