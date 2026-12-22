// Native menu commands bypass the async publisher. Keep their ordering available without loading it.
export function createClipboardCopyOrder() {
  let sequence = 0
  let fence = 0
  function reserve() {
    return ++sequence
  }
  function published(request = reserve()) {
    // An earlier async write can finish after a native Copy command.
    fence = Math.max(fence, request)
  }
  return {
    reserve,
    published,
    snapshot: () => fence,
    superseded: (request: number) => fence > request
  }
}

export const clipboardCopyOrder = createClipboardCopyOrder()
