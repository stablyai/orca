export function getPaletteEnterAction({
  query,
  deferredQuery,
  waitingForSettings,
  explicitSelection,
  droppedNavigation
}: {
  query: string
  deferredQuery: string
  waitingForSettings: boolean
  explicitSelection: boolean
  droppedNavigation: boolean
}): 'activate' | 'defer' | 'discard' {
  if (query !== deferredQuery) {
    return 'discard'
  }
  if (!waitingForSettings || explicitSelection) {
    return 'activate'
  }
  return droppedNavigation ? 'discard' : 'defer'
}
