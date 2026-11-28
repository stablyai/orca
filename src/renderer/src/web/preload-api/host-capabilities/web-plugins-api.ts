import type { PluginsApi } from '../../../../../preload/api/plugins/plugin-host-api'

/** Desktop-only: plugins run in the desktop app. Explicit because the fallback's `undefined`
 *  crashes callers expecting lists and records. */
export function createWebPluginsApi(): Pick<
  PluginsApi,
  | 'getAutoUpdateState'
  | 'takeUpdateReviewNotices'
  | 'settleUpdateReviewNotices'
  | 'getInstallCounts'
> {
  return {
    getAutoUpdateState: () => Promise.resolve({ updated: {}, needsReview: {} }),
    // Why empty: taking holds the host's notices for this client, which would keep them from its
    // desktop app.
    takeUpdateReviewNotices: () => Promise.resolve([]),
    settleUpdateReviewNotices: () => Promise.resolve(),
    getInstallCounts: () => Promise.resolve({})
  }
}
