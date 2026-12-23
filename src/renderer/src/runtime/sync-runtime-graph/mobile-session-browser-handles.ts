export type BrowserPageReferenceHandle = {
  remotePageId: string
  environmentId?: string
  staged?: true
  stagedClientHosted?: true
  restoredFromSession?: true
}

export function browserPageReferenceHandlesEqual(
  a: BrowserPageReferenceHandle | undefined,
  b: BrowserPageReferenceHandle | undefined
): boolean {
  return (
    a?.remotePageId === b?.remotePageId &&
    a?.environmentId === b?.environmentId &&
    a?.staged === b?.staged &&
    a?.stagedClientHosted === b?.stagedClientHosted &&
    a?.restoredFromSession === b?.restoredFromSession
  )
}

export function browserPageReferenceHandleRecordsEqual(
  a: Readonly<Record<string, BrowserPageReferenceHandle>>,
  b: Readonly<Record<string, BrowserPageReferenceHandle>>
): boolean {
  if (a === b) {
    return true
  }
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && browserPageReferenceHandlesEqual(a[key], b[key]))
  )
}

export function browserPageReferenceHandleMapsEqual(
  a: ReadonlyMap<string, BrowserPageReferenceHandle>,
  b: ReadonlyMap<string, BrowserPageReferenceHandle>
): boolean {
  if (a === b) {
    return true
  }
  if (a.size !== b.size) {
    return false
  }
  for (const [pageId, handle] of a) {
    if (!browserPageReferenceHandlesEqual(handle, b.get(pageId))) {
      return false
    }
  }
  return true
}
