export type ExplicitPaletteSelection = { query: string; itemId: string }

export function getPaletteEnterAction({
  query,
  deferredQuery,
  waitingForSettings,
  selectedItemId,
  explicitSelection,
  droppedNavigation
}: {
  query: string
  deferredQuery: string
  waitingForSettings: boolean
  selectedItemId: string | null
  explicitSelection: ExplicitPaletteSelection | null
  droppedNavigation: boolean
}): 'activate' | 'defer' | 'discard' {
  if (query !== deferredQuery) {
    return waitingForSettings && !explicitSelection && !droppedNavigation ? 'defer' : 'discard'
  }
  if (explicitSelection?.query === query && explicitSelection.itemId === selectedItemId) {
    return 'activate'
  }
  if (droppedNavigation) {
    return 'discard'
  }
  return waitingForSettings ? 'defer' : 'activate'
}
