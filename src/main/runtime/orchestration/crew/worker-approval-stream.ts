import type { readCrewApprovals } from './crew-query'
import type { CrewInvalidation } from './crew-changes'
import type {
  OrchestrationCrewRow,
  OrchestrationWorkerApprovalEntry,
  OrchestrationWorkerApprovalsFrame
} from '../../../../shared/orchestration/orchestration-crew'

export type WorkerApprovalStreamSources = {
  /** The mailboxes the party's workers report to; re-read only when topology changes. */
  mailboxes: () => string[]
  /** The approval rows in those mailboxes, compared to tell whether anything changed. */
  approvals: (mailboxes: string[]) => ReturnType<typeof readCrewApprovals>
  /** The party's workers, each with its approvals; read only once the approval rows changed. */
  workers: () => readonly OrchestrationCrewRow[]
  watch: (wake: (facets: CrewInvalidation) => void) => () => void
}

/** A chat's worker approvals: woken by its own mail and Run changes, never by agent status, so an
 *  agent's turn costs a chat nothing; the crew is read only when the approvals themselves change. */
export function subscribeWorkerApprovals(
  sources: WorkerApprovalStreamSources,
  emit: (frame: OrchestrationWorkerApprovalsFrame) => void
): () => void {
  return subscribeWorkerApprovalReports(sources, (rows) => {
    const entries = rows.length ? approvalEntries(sources.workers()) : []
    return () => {
      emit({ type: 'begin' })
      for (const entry of entries) {
        emit({ type: 'approval', entry })
      }
      emit({ type: 'complete' })
    }
  })
}

/** Tab status only needs validated reports, not the crew's display rows. */
export function subscribeWorkerApprovalReports(
  sources: Omit<WorkerApprovalStreamSources, 'workers'>,
  prepare: (rows: ReturnType<typeof readCrewApprovals>) => () => void,
  initialRead: 'required' | 'retry-on-change' = 'retry-on-change',
  onRefreshFailure?: (retry: () => void) => void
): () => void {
  let alive = true
  let queued = false
  let mailboxes: Set<string> | undefined
  // Mail arrived for the party since the last read; a first read has everything to read.
  let mailed = true
  let previous: string | undefined
  let readMailboxes: string | undefined
  const publish = (required = false) => {
    if (!alive) {
      return
    }
    let deliver: () => void
    try {
      mailboxes ??= new Set(sources.mailboxes())
      const key = [...mailboxes].join('\n')
      // A Run or Dispatch change matters only to listed approvals or to the mailboxes it moves;
      // new approvals arrive as mail.
      if (!mailed && key === readMailboxes && previous === '[]') {
        return
      }
      mailed = false
      readMailboxes = key
      const rows = mailboxes.size ? sources.approvals([...mailboxes]) : []
      const serialized = JSON.stringify(rows)
      if (serialized === previous) {
        return
      }
      previous = serialized
      deliver = prepare(rows)
    } catch (error) {
      // A tab must retry setup before it can distinguish running work from an open approval.
      if (required) {
        throw error
      }
      // A tab can request another read without waiting for mail. Cards retry on the next change.
      mailboxes = undefined
      mailed = true
      previous = undefined
      readMailboxes = undefined
      onRefreshFailure?.(schedule)
      return
    }
    // A partial frame batch is a delivery failure, not an unreadable mailbox.
    deliver()
  }
  const unwatch = sources.watch((facets) => {
    const addressed = facets.has('traffic') ? facets.trafficAddresses : undefined
    if (addressed) {
      if (mailboxes && ![...addressed].some((address) => mailboxes!.has(address))) {
        return
      }
      mailed = true
    } else if (facets.has('topology') || facets.has('traffic')) {
      // Runs, Dispatches or routing moved: Orca's approval reports are only ever inserted, addressed.
      mailboxes = undefined
    } else {
      return
    }
    schedule()
  })
  function schedule() {
    if (queued) {
      return
    }
    queued = true
    queueMicrotask(() => {
      queued = false
      try {
        publish()
      } catch (error) {
        stop()
        console.warn('[orchestration] delivering worker approvals failed', error)
      }
    })
  }
  const stop = () => {
    alive = false
    unwatch()
  }
  try {
    publish(initialRead === 'required')
    return stop
  } catch (error) {
    stop()
    throw error
  }
}

function approvalEntries(
  workers: readonly OrchestrationCrewRow[]
): OrchestrationWorkerApprovalEntry[] {
  return workers
    .flatMap(({ approvals, ...worker }) => (approvals ?? []).map((entry) => ({ ...entry, worker })))
    .sort((a, b) => (a.askedAt ?? a.at).localeCompare(b.askedAt ?? b.at))
}
