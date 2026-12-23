import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'

export const SidebarActivityList = lazyWithPreload(
  () =>
    import('../thread-list/activity-thread-list-pane').then((module) => ({
      default: module.ActivityThreadListPane
    })),
  { reloadKey: 'sidebar-activity-list' }
)

export const preloadSidebarActivityList = SidebarActivityList.preload
