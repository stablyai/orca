import { create } from 'zustand'
import type { PluginUpdateReviewNotice } from '../../../../../shared/plugins/catalog/plugin-update-policy'

/** Held updates the toast shows; PluginUpdateReviewHost renders them. */
export const usePluginUpdateReviewNoticesStore = create<{
  notices: readonly PluginUpdateReviewNotice[]
}>(() => ({ notices: [] }))

/**
 * Adds held updates main just reported. A later batch joins the open toast instead of hiding an
 * earlier one; a newer version of a plugin replaces its older notice.
 */
export function announcePluginUpdateReviews(fresh: readonly PluginUpdateReviewNotice[]): void {
  if (fresh.length === 0) {
    return
  }
  const freshKeys = new Set(fresh.map((notice) => notice.pluginKey))
  usePluginUpdateReviewNoticesStore.setState(({ notices }) => ({
    notices: [...notices.filter((notice) => !freshKeys.has(notice.pluginKey)), ...fresh]
  }))
}

/** Drops exactly the notices handled; one that arrived meanwhile, even a newer version, stays. */
export function resolvePluginUpdateReviews(handled: readonly PluginUpdateReviewNotice[]): void {
  const done = new Set(handled.map((notice) => notice.offerId))
  usePluginUpdateReviewNoticesStore.setState(({ notices }) => ({
    notices: notices.filter((notice) => !done.has(notice.offerId))
  }))
}

/**
 * Tells main whether these notices reached the screen. Shown, main records them as told. Not shown
 * (the toast failed to load), they leave the toast and main offers them again on its next take.
 */
export function settlePluginUpdateReviews(
  notices: readonly PluginUpdateReviewNotice[],
  shown: boolean
): void {
  if (!shown) {
    resolvePluginUpdateReviews(notices)
  }
  void window.api?.plugins
    ?.settleUpdateReviewNotices?.({
      shown,
      notices: notices.map(({ pluginKey, offerId }) => ({ pluginKey, offerId }))
    })
    // Why ignored: an older host has nothing to settle, and an unsettled notice is told again later.
    .catch(() => undefined)
}

/** A new set of offers remounts the toast so it reloads the notices it shows. */
export const pluginUpdateReviewNoticesKey = (
  notices: readonly PluginUpdateReviewNotice[]
): string => notices.map((notice) => notice.offerId).join(',')
