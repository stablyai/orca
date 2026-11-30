let nextRendererOwnedPaneTitleRevision = 1

const authoritativeRevisionsByPaneTitleRecord = new WeakMap<
  Record<number, string>,
  Readonly<Record<number, number>>
>()

export function getRendererOwnedPaneTitleRevision(
  paneTitles: Record<number, string> | undefined,
  paneId: number | undefined
): number | undefined {
  if (!paneTitles || paneId === undefined) {
    return undefined
  }
  return authoritativeRevisionsByPaneTitleRecord.get(paneTitles)?.[paneId]
}

export function syncedPaneTitleFields(
  paneTitles: Record<number, string> | undefined,
  paneId: number | undefined
): { paneTitle: string | null; paneTitleAuthoritativeRevision?: number } {
  const paneTitle = (paneId === undefined ? null : paneTitles?.[paneId]) ?? null
  const paneTitleAuthoritativeRevision = getRendererOwnedPaneTitleRevision(paneTitles, paneId)
  return paneTitleAuthoritativeRevision !== undefined
    ? { paneTitle, paneTitleAuthoritativeRevision }
    : { paneTitle }
}

export function attachRendererOwnedPaneTitleRevisions(
  previousRecord: Record<number, string> | undefined,
  nextRecord: Record<number, string>,
  updatedPaneIds: ReadonlyMap<number, boolean> | undefined
): void {
  const prevRevs = previousRecord
    ? authoritativeRevisionsByPaneTitleRecord.get(previousRecord)
    : undefined
  let nextRevs: Record<number, number> | null = prevRevs ? { ...prevRevs } : null
  if (updatedPaneIds) {
    for (const [paneId, isAuthoritative] of updatedPaneIds) {
      if (isAuthoritative) {
        nextRevs ??= {}
        nextRevs[paneId] = nextRendererOwnedPaneTitleRevision
        nextRendererOwnedPaneTitleRevision += 1
      } else if (nextRevs && paneId in nextRevs) {
        delete nextRevs[paneId]
      }
    }
  }
  if (nextRevs && Object.keys(nextRevs).length > 0) {
    authoritativeRevisionsByPaneTitleRecord.set(nextRecord, nextRevs)
  }
}
