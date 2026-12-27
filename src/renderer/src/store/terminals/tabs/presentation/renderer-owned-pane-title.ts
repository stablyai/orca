let nextRendererOwnedPaneTitleRevision = 1

export type RuntimePaneTitleAuthoritativeRevisionByTabId = Record<string, Record<number, number>>

export function buildUpdatedPaneTitleAuthoritativeRevisions(
  currentByTabId: RuntimePaneTitleAuthoritativeRevisionByTabId | undefined,
  authoritativeWritesByTabId: ReadonlyMap<string, ReadonlyMap<number, boolean>> | null | undefined
): RuntimePaneTitleAuthoritativeRevisionByTabId | null {
  if (!authoritativeWritesByTabId || authoritativeWritesByTabId.size === 0) {
    return null
  }
  const base = currentByTabId ?? {}
  let nextByTabId: RuntimePaneTitleAuthoritativeRevisionByTabId | null = null
  for (const [tabId, writes] of authoritativeWritesByTabId) {
    const currentByPane = base[tabId]
    let nextByPane: Record<number, number> | null = null
    for (const [paneId, isAuthoritative] of writes) {
      if (isAuthoritative) {
        nextByPane ??= currentByPane ? { ...currentByPane } : {}
        nextByPane[paneId] = nextRendererOwnedPaneTitleRevision
        nextRendererOwnedPaneTitleRevision += 1
      } else if (nextByPane ? paneId in nextByPane : currentByPane && paneId in currentByPane) {
        nextByPane ??= { ...currentByPane }
        delete nextByPane[paneId]
      }
    }
    if (nextByPane === null) {
      continue
    }
    nextByTabId ??= { ...base }
    if (Object.keys(nextByPane).length > 0) {
      nextByTabId[tabId] = nextByPane
    } else {
      delete nextByTabId[tabId]
    }
  }
  return nextByTabId
}

export function clearPaneTitleAuthoritativeRevision(
  currentByTabId: RuntimePaneTitleAuthoritativeRevisionByTabId | undefined,
  tabId: string,
  paneId: number
): RuntimePaneTitleAuthoritativeRevisionByTabId | null {
  const currentByPane = currentByTabId?.[tabId]
  if (!currentByPane || !(paneId in currentByPane)) {
    return null
  }
  const nextByPane = { ...currentByPane }
  delete nextByPane[paneId]
  const nextByTabId = { ...currentByTabId }
  if (Object.keys(nextByPane).length > 0) {
    nextByTabId[tabId] = nextByPane
  } else {
    delete nextByTabId[tabId]
  }
  return nextByTabId
}

export function syncedPaneTitleFields(
  paneTitles: Record<number, string> | undefined,
  authoritativeRevisions: Record<number, number> | undefined,
  paneId: number | undefined
): { paneTitle: string | null; paneTitleAuthoritativeRevision?: number } {
  const paneTitle = (paneId === undefined ? null : paneTitles?.[paneId]) ?? null
  const paneTitleAuthoritativeRevision =
    paneId === undefined || paneTitle === null ? undefined : authoritativeRevisions?.[paneId]
  return paneTitleAuthoritativeRevision !== undefined
    ? { paneTitle, paneTitleAuthoritativeRevision }
    : { paneTitle }
}
