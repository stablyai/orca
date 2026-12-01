import type { BrowserSlice, BrowserSliceSet } from '../browser-slice-contract'

export function createBrowserPopoutActions(
  set: BrowserSliceSet
): Pick<BrowserSlice, 'setBrowserPagePoppedOut'> {
  return {
    setBrowserPagePoppedOut: (pageId, poppedOut) =>
      set((s) => {
        if (Boolean(s.browserPoppedOutPageIds[pageId]) === poppedOut) {
          return s
        }
        if (poppedOut) {
          return { browserPoppedOutPageIds: { ...s.browserPoppedOutPageIds, [pageId]: true } }
        }
        const { [pageId]: _removed, ...rest } = s.browserPoppedOutPageIds
        return { browserPoppedOutPageIds: rest }
      })
  }
}
