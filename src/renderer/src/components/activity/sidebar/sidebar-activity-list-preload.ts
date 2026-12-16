import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'

const activityListChunk = lazyWithPreload(
  () =>
    import('../thread-list/activity-thread-list-pane').then((module) => ({
      default: module.ActivityThreadListPane
    })),
  { reloadKey: 'sidebar-activity-list' }
)

export const preloadSidebarActivityList = activityListChunk.preload
export const createSidebarActivityList = activityListChunk.forMount
