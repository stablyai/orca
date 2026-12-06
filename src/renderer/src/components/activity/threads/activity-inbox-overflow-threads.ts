// Threads for read panes past the shared history budget: only the inbox lists read rows, so only it builds them.
import type { ActivityEventsBuildOutput } from '../events/activity-live-pane-slot-cache'
import { buildAgentPaneThreads, createAgentPaneThreadReuseCache } from './activity-thread-builder'
import type { ActivityThreadSnapshot } from './activity-thread-projection'
import type { AgentPaneThread } from './activity-thread-types'

const NO_LIVE_AGENTS: ActivityEventsBuildOutput['liveAgentByPaneKey'] = {}

let overflow: {
  cache: ReturnType<typeof createAgentPaneThreadReuseCache>
  base: ActivityThreadSnapshot | null
  build: ActivityEventsBuildOutput | null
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
  build: ActivityEventsBuildOutput | null
): ActivityThreadSnapshot {
  if (!build || build.readOverflow.length === 0) {
    overflow = null
    return base
  }
  overflow ??= {
    cache: createAgentPaneThreadReuseCache(),
    base: null,
    build: null,
    threads: null,
    snapshot: null
  }
  if (overflow.snapshot && overflow.base === base && overflow.build === build) {
    return overflow.snapshot
  }
  // A pane with any listed event or a live turn already has its thread in `base`.
  const listed = new Set(build.events.map((event) => event.entry.paneKey))
  const threads = buildAgentPaneThreads(
    {
      events: build.readOverflow.filter(
        (event) =>
          !listed.has(event.entry.paneKey) && !build.liveAgentByPaneKey[event.entry.paneKey]
      ),
      liveAgentByPaneKey: NO_LIVE_AGENTS,
      paneEntryByPaneKey: build.paneEntryByPaneKey,
      generatedTitlesEnabled: base.storeData.generatedTitlesEnabled
    },
    overflow.cache
  )
  const previous = overflow.snapshot
  // Same rows as last time: keep the list's identity so the inbox's memos hold.
  const allThreads =
    previous && overflow.base?.allThreads === base.allThreads && overflow.threads === threads
      ? previous.allThreads
      : [...base.allThreads, ...threads]
  const snapshot =
    previous?.allThreads === allThreads && previous.storeData === base.storeData
      ? previous
      : { storeData: base.storeData, allThreads }
  overflow.base = base
  overflow.build = build
  overflow.threads = threads
  overflow.snapshot = snapshot
  return snapshot
}
