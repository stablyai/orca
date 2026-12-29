import { forgetBrowserAgentPage } from '@/lib/browser/agent-activity/browser-agent-activity-state'
import { annotateBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { recordDraft } from '../../record-transitions/keyed-record-transitions'
import type { AppState } from '../../types'
import { shownOutside } from './frame-records-shown-outside'
import {
  browserPagesServerTakesBack,
  isBrowserTabRunElsewhere
} from './paired-desktop-browser-tabs'
import type { LayoutFrameSlices } from './workspace-layout-frame-slices'
import type { LayoutFrameStoreState } from './workspace-layout-frame-store-patch'

type BrowserPagesPatch = Partial<
  Pick<
    AppState,
    | 'browserPagesByWorkspace'
    | 'remoteBrowserPageHandlesByPageId'
    | 'browserAnnotationsByPageId'
    | 'browserAnnotationMarkerIdsByPageId'
  >
>

/** Pages, their notes and handles are this window's: a frame brings those of a tab it has not seen
 *  and drops those of a tab main closed, or that its server takes back from a paired desktop. */
export function browserPagesPatch(
  state: LayoutFrameStoreState,
  built: LayoutFrameSlices,
  keys: readonly string[]
): BrowserPagesPatch {
  const patch: BrowserPagesPatch = {}
  const takenBackPages = browserPagesServerTakesBack(state, built, keys)
  const builtBrowserTabIds = new Set(
    keys.flatMap((key) => (built.browserTabsByWorktree[key] ?? []).map((tab) => tab.id))
  )
  const browserTabElsewhere = shownOutside(state.browserTabsByWorktree, keys)
  const closedBrowserTabIds = keys.flatMap((key) =>
    (state.browserTabsByWorktree[key] ?? [])
      .filter(
        (tab) =>
          takenBackPages.has(tab.id) ||
          (!builtBrowserTabIds.has(tab.id) && !browserTabElsewhere(tab.id))
      )
      .map((tab) => tab.id)
  )
  const closedBrowserTabIdSet = closedBrowserTabIds.length > 0 ? new Set(closedBrowserTabIds) : null
  const closedPageIds = new Set(
    closedBrowserTabIds.flatMap((id) =>
      (state.browserPagesByWorkspace[id] ?? []).map((page) => page.id)
    )
  )
  closedPageIds.forEach(forgetBrowserAgentPage)
  const addedPages = Object.entries(built.browserPagesByWorkspace).filter(
    ([id]) => !(id in state.browserPagesByWorkspace) || closedBrowserTabIdSet?.has(id) === true
  )
  const takenBackPageIds = new Set([...takenBackPages.values()].flat().map((page) => page.id))
  const addedHandles = Object.entries(built.remoteBrowserPageHandlesByPageId).filter(
    ([id]) =>
      !takenBackPageIds.has(id) &&
      (!(id in state.remoteBrowserPageHandlesByPageId) || closedPageIds.has(id))
  )
  if (closedBrowserTabIds.length > 0 || addedPages.length > 0) {
    const pages = { ...state.browserPagesByWorkspace }
    for (const id of closedBrowserTabIds) {
      delete pages[id]
    }
    for (const [id, list] of addedPages) {
      pages[id] = takenBackPages.get(id) ?? list
    }
    patch.browserPagesByWorkspace = pages
  }
  if (closedPageIds.size > 0 || addedHandles.length > 0) {
    const handles: AppState['remoteBrowserPageHandlesByPageId'] = Object.fromEntries([
      ...Object.entries(state.remoteBrowserPageHandlesByPageId).filter(
        ([id]) => !closedPageIds.has(id)
      ),
      ...addedHandles
    ])
    patch.remoteBrowserPageHandlesByPageId = annotateBrowserPageHandles(
      handles,
      [...closedPageIds, ...addedHandles.map(([id]) => id)],
      state.remoteBrowserPageHandlesByPageId
    )
  }
  if (closedPageIds.size > 0 || addedPages.length > 0) {
    // Main holds the notes of local and desktopOnly tabs only; others' notes live in this window.
    const pageIdsWithNotesOnlyHere = new Set(
      keys.flatMap((key) =>
        (state.browserTabsByWorktree[key] ?? [])
          .filter(
            (tab) =>
              closedBrowserTabIdSet?.has(tab.id) === true &&
              isBrowserTabRunElsewhere(state, key, tab)
          )
          .flatMap((tab) => (state.browserPagesByWorkspace[tab.id] ?? []).map((page) => page.id))
      )
    )
    const notes = recordDraft(state.browserAnnotationsByPageId)
    const markers = recordDraft(state.browserAnnotationMarkerIdsByPageId)
    const addedPageIds = new Set(addedPages.flatMap(([, list]) => list.map((page) => page.id)))
    for (const id of closedPageIds) {
      if (!addedPageIds.has(id) && !pageIdsWithNotesOnlyHere.has(id)) {
        notes.delete(id)
        markers.delete(id)
      }
    }
    for (const id of addedPageIds) {
      const arrived = built.browserAnnotationsByPageId[id]
      if (arrived && !closedPageIds.has(id)) {
        notes.set(id, arrived)
      }
    }
    const nextNotes = notes.finish()
    const nextMarkers = markers.finish()
    if (nextNotes !== state.browserAnnotationsByPageId) {
      patch.browserAnnotationsByPageId = nextNotes
    }
    if (nextMarkers !== state.browserAnnotationMarkerIdsByPageId) {
      patch.browserAnnotationMarkerIdsByPageId = nextMarkers
    }
  }
  return patch
}
