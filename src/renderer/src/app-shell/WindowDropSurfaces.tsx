import { TabSpotHighlight, useShownTabSpot } from '@/components/tab-group/drag/TabSpotHighlight'
import { WindowDropHighlightOverlay } from './chrome/WindowDropHighlightOverlay'

export function WindowDropSurfaces(): React.JSX.Element {
  // The place under the tab says more than the whole window's outline.
  const tabSpotShown = useShownTabSpot() !== null
  return (
    <>
      <WindowDropHighlightOverlay hidden={tabSpotShown} />
      <TabSpotHighlight />
    </>
  )
}
