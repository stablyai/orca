// Native menu commands bypass the async publisher. Keep their ordering available without loading it.
export function createClipboardCopyOrder() {
  let sequence = 0
  let fence = 0
  let writing = false
  const selections = new WeakMap<Pick<Electron.WebContents, 'id'>, number>()
  function reserve() {
    return ++sequence
  }
  function published(request = reserve()) {
    // An earlier async write can finish after a native Copy command.
    fence = Math.max(fence, request)
  }
  async function runExclusive(write: () => Promise<void>) {
    writing = true
    try {
      await write()
    } finally {
      writing = false
    }
  }
  function copyNative(
    target: Pick<Electron.WebContents, 'copy'>,
    sender?: Pick<Electron.WebContents, 'id'>
  ) {
    // Never replay a native command against a selection that may have changed.
    if (writing) {
      if (!sender) {
        return false
      }
      const ticket = reserve()
      selections.set(sender, ticket)
      return ticket
    }
    try {
      target.copy()
    } catch {
      return false
    }
    published()
    return true
  }
  function takeSelection(sender: Pick<Electron.WebContents, 'id'>, ticket: number) {
    return selections.get(sender) === ticket && selections.delete(sender)
  }
  return {
    runExclusive,
    copyNative,
    takeSelection,
    reserve,
    published,
    snapshot: () => fence,
    superseded: (request: number) => fence > request
  }
}

export const clipboardCopyOrder = createClipboardCopyOrder()
