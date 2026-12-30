import { activityPaneContext } from '../../activity/events/activity-event-builder'
import { createActivityEventBuildCache } from '../../activity/events/activity-event-build-cache'
import { buildLiveActivityPaneSlot } from '../../activity/events/activity-live-pane-builder'
import { buildPaneThread } from '../../activity/threads/activity-thread-builder'
import type { ActivityThreadInputs } from '../../activity/threads/activity-thread-projection'
import { activityEventsArgsFromStoreData } from '../../activity/threads/use-agent-pane-thread-store-data'
import type { SidebarThread } from './thread-record'

// The hidden sidebar still records turns before their tabs close, without assembling the inbox.
export function createHistoryUpdates() {
  const cache = createActivityEventBuildCache()
  return (inputs: ActivityThreadInputs, keys: ReadonlySet<string>) => {
    const replacements: SidebarThread[] = []
    if (!keys.size) {
      return replacements
    }
    const { storeData, chatNames } = inputs
    const args = activityEventsArgsFromStoreData(storeData, chatNames, Date.now())
    const { paneBuildCtx } = activityPaneContext(args, cache)
    for (const key of keys) {
      const entry = storeData.agentStatusByPaneKey.get(key)
      if (!entry || entry.paneKey !== key) {
        return null
      }
      const { build } = buildLiveActivityPaneSlot(paneBuildCtx, key, entry, null)
      if (!build || build.rowEntry.paneKey !== key || (!build.live && !build.events.length)) {
        return null
      }
      replacements.push(
        buildPaneThread(
          key,
          {
            events: build.events,
            live: build.live ?? undefined,
            paneEntry: build.rowEntry
          },
          storeData.generatedTitlesEnabled
        )
      )
    }
    return replacements
  }
}
