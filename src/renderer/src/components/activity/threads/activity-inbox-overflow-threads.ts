// Threads for read panes past the shared history budget: only the inbox lists read rows, so only it builds them.
import { clearOverflowIndexes, overflowIndex } from '../events/activity-event-incremental-pass'
import type { ActivityEventsBuildOutput } from '../events/activity-live-pane-slot-cache'
import { buildAgentPaneThreads, createAgentPaneThreadReuseCache } from './activity-thread-builder'
import { linkInboxRows } from './activity-thread-replacements'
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
  clearOverflowIndexes()
}

/** Keeps the cache while an inbox reads it; another `all` reader alone must not hold closed panes' threads. */
export function holdInboxOverflowThreads(): () => void {
  inboxReaders += 1
  return () => {
    inboxReaders -= 1
    if (inboxReaders === 0) {
      releaseInboxOverflowThreads()
    }
  }
}

/** `base` plus the overflow panes' threads, from the build `base` was made from; `base` itself when none. */
export function withInboxOverflowThreads(
  base: ActivityThreadSnapshot,
  build: ActivityEventsBuildOutput | null,
  listed: ReadonlyMap<string, unknown>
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
  // The all projection already indexes both listed events and live panes.
  const index = overflowIndex(build)
  const unchanged =
    overflow.build &&
    overflowIndex(overflow.build) === index &&
    overflow.base?.storeData.generatedTitlesEnabled === base.storeData.generatedTitlesEnabled
  const threads =
    unchanged && overflow.threads
      ? overflow.threads
      : buildAgentPaneThreads(
          {
            events: build.readOverflow.filter((event) => !listed.has(event.entry.paneKey)),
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
  if (allThreads !== previous?.allThreads) {
    linkInboxRows(
      allThreads,
      base.allThreads,
      overflow.threads === threads ? previous?.allThreads : undefined
    )
  }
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
