// Threads for read panes past the shared history budget: only the inbox lists read rows, so only it builds them.
import type { ActivityEventsBuildOutput } from '../events/activity-live-pane-slot-cache'
import type { ActivityEventBuildCache } from '../events/activity-event-build-cache'
import {
  createThreadProjection,
  projectAgentPaneThreadsForMode,
  type ThreadProjection
} from './activity-thread-order-index'
import type { ActivityThreadSnapshot } from './activity-thread-projection'
import type { AgentPaneThread } from './activity-thread-types'

let overflow: {
  projection: ThreadProjection
  base: ActivityThreadSnapshot | null
  threads: AgentPaneThread[] | null
  snapshot: ActivityThreadSnapshot | null
} | null = null
let inboxReaders = 0

export function releaseInboxOverflowThreads(): void {
  overflow = null
}

/** Keeps the cache while an inbox reads it; another `all` reader alone must not hold closed panes' threads. */
export function holdInboxOverflowThreads(): () => void {
  inboxReaders += 1
  return () => {
    inboxReaders -= 1
    if (inboxReaders === 0) {
      overflow = null
    }
  }
}

/** `base` plus the overflow panes' threads, from the build `base` was made from; `base` itself when none. */
export function withInboxOverflowThreads(
  base: ActivityThreadSnapshot,
  build: ActivityEventsBuildOutput | null,
  events: ActivityEventBuildCache
): ActivityThreadSnapshot {
  if (!build) {
    overflow = null
    return base
  }
  overflow ??= {
    projection: createThreadProjection(),
    base: null,
    threads: null,
    snapshot: null
  }
  if (overflow.snapshot && overflow.base === base && overflow.projection.build === build) {
    return overflow.snapshot
  }
  const threads = projectAgentPaneThreadsForMode(
    'overflow',
    events,
    build,
    base.storeData.generatedTitlesEnabled,
    overflow.projection
  )
  if (!threads.length) {
    overflow.base = base
    overflow.threads = threads
    overflow.snapshot = base
    return base
  }
  const previous = overflow.snapshot
  // Same rows as last time: keep the list's identity so the inbox's memos hold.
  const allThreads =
    previous && overflow.base?.allThreads === base.allThreads && overflow.threads === threads
      ? previous.allThreads
      : base.allThreads.concat(threads)
  const snapshot =
    previous?.allThreads === allThreads && previous.storeData === base.storeData
      ? previous
      : { storeData: base.storeData, allThreads }
  overflow.base = base
  overflow.threads = threads
  overflow.snapshot = snapshot
  return snapshot
}
