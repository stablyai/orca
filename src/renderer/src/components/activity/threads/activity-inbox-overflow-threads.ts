// Threads for read panes past the shared history budget: only the inbox lists read rows, so only it builds them.
import type { ActivityEventsBuildOutput } from '../events/activity-live-pane-slot-cache'
import { buildAgentPaneThreads, createAgentPaneThreadReuseCache } from './activity-thread-builder'
import type { ActivityThreadSnapshot } from './activity-thread-projection'

const NO_LIVE_AGENTS: ActivityEventsBuildOutput['liveAgentByPaneKey'] = {}

let overflow: {
  cache: ReturnType<typeof createAgentPaneThreadReuseCache>
  base: ActivityThreadSnapshot | null
  build: ActivityEventsBuildOutput | null
  snapshot: ActivityThreadSnapshot | null
} | null = null

export function releaseInboxOverflowThreads(): void {
  overflow = null
}

/** `base` plus the overflow panes' threads, from the build `base` was made from; `base` itself when none. */
export function withInboxOverflowThreads(
  base: ActivityThreadSnapshot,
  build: ActivityEventsBuildOutput | null
): ActivityThreadSnapshot {
  if (!build || build.readOverflow.length === 0) {
    return base
  }
  overflow ??= { cache: createAgentPaneThreadReuseCache(), base: null, build: null, snapshot: null }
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
  overflow.base = base
  overflow.build = build
  overflow.snapshot = { storeData: base.storeData, allThreads: [...base.allThreads, ...threads] }
  return overflow.snapshot
}
