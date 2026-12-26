import { PR_BATCH_SIZE, readPRsTogether } from '../../client/lookup/pull-request-sidebar-batch'
import type { PRRefreshQueueEntry } from './pr-refresh-queue'

// The selected row never waits for others.
function canShareRead(entry: PRRefreshQueueEntry): boolean {
  return (
    entry.reason === 'visible' &&
    !entry.candidate.isSelected &&
    !entry.hosted &&
    !entry.watch &&
    !entry.bypassBackgroundBudget
  )
}

/** `next` and the other due rows of its repository that one request can read with it. Each still
 *  takes its own place in the background budget, so grouping never adds reads. */
export function rowsToReadTogether(
  next: PRRefreshQueueEntry,
  ordered: readonly PRRefreshQueueEntry[],
  remainingBudget: number
): PRRefreshQueueEntry[] {
  if (!canShareRead(next)) {
    return [next]
  }
  const { repoPath, connectionId, localGitOptions } = next.candidate
  const now = Date.now()
  const others = ordered.filter(
    (entry) =>
      entry !== next &&
      entry.dueAt <= now &&
      canShareRead(entry) &&
      entry.candidate.repoPath === repoPath &&
      (entry.candidate.connectionId ?? null) === (connectionId ?? null) &&
      entry.candidate.localGitOptions?.wslDistro === localGitOptions?.wslDistro
  )
  return [next, ...others].slice(0, Math.max(1, Math.min(PR_BATCH_SIZE, remainingBudget)))
}

/** Runs one group beside the queue, so a selection or event never waits for background rows. */
export class PRRefreshRowGroup {
  private running = false

  constructor(private readonly onSettled: () => void) {}

  startable(ordered: PRRefreshQueueEntry[]): PRRefreshQueueEntry[] {
    return this.running ? ordered.filter((entry) => !canShareRead(entry)) : ordered
  }

  async start(reads: (() => Promise<void>)[]): Promise<void> {
    if (reads.length === 1) {
      return readPRsTogether(reads)
    }
    this.running = true
    void readPRsTogether(reads).finally(() => {
      this.running = false
      this.onSettled()
    })
  }
}
