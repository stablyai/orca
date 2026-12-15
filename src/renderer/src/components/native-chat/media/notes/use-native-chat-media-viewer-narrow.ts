import { useEffect, useState } from 'react'

/** Below this width the notes panel becomes a bottom sheet. */
const NARROW_WIDTH = 720
/** A video keeps a slimmer side panel down to this width: a bottom sheet would leave its frame and
 *  controls too little height. */
const COMPACT_MIN_WIDTH = 560

/** Where the notes panel goes: beside the media, slimmer beside a video in a mid-width window, or a
 *  bottom sheet when narrow. */
export type NativeChatMediaViewerLayout = 'wide' | 'compact' | 'sheet'

function layoutFor(width: number, compactAllowed: boolean): NativeChatMediaViewerLayout {
  if (width >= NARROW_WIDTH) {
    return 'wide'
  }
  return compactAllowed && width >= COMPACT_MIN_WIDTH ? 'compact' : 'sheet'
}

export function useNativeChatMediaViewerLayout(
  compactAllowed: boolean
): NativeChatMediaViewerLayout {
  const [layout, setLayout] = useState(() => layoutFor(window.innerWidth, compactAllowed))
  useEffect(() => {
    // Only a change of layout renders again, not every pixel of a resize.
    const onResize = (): void => setLayout(layoutFor(window.innerWidth, compactAllowed))
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [compactAllowed])
  return layout
}
