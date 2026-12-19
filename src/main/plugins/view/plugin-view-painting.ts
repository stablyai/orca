import type { WebContents } from 'electron'

// A visible panel and overlapping shots can independently need the same renderer awake.
const paintingRequests = new WeakMap<WebContents, { count: number }>()

export function keepPluginViewPainting(contents: WebContents): () => void {
  let requests = paintingRequests.get(contents)
  if (!requests) {
    if (contents.isDestroyed() || !contents.getBackgroundThrottling()) {
      return () => {}
    }
    contents.setBackgroundThrottling(false)
    requests = { count: 0 }
    paintingRequests.set(contents, requests)
  }
  requests.count += 1
  return () => {
    requests.count -= 1
    if (requests.count > 0) {
      return
    }
    paintingRequests.delete(contents)
    if (!contents.isDestroyed()) {
      contents.setBackgroundThrottling(true)
    }
  }
}
