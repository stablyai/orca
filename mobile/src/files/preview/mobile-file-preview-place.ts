import { createContext, useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import type {
  MobileFilePreviewLineColumn,
  MobileFilePreviewPlace
} from './mobile-file-preview-line-column'

type PlaceHandover = {
  /** Where the next view starts; null leaves it to the link or the top. */
  start: MobileFilePreviewPlace | null
  /** Set by the view on screen: where it is now. A drawn HTML page or SVG has no lines to tell. */
  readRef: RefObject<(() => MobileFilePreviewPlace | null) | null>
}

/** Carries the line being read, or typed on, across Edit, Save and the Preview / Source switch. */
export const MobileFilePreviewPlaceContext = createContext<PlaceHandover | null>(null)

export function useMobileFilePreviewPlace(link: MobileFilePreviewLineColumn | null) {
  const readRef: PlaceHandover['readRef'] = useRef(null)
  const [kept, setKept] = useState<{ place: MobileFilePreviewPlace; link: typeof link }>()
  const keepPlace = useCallback(() => {
    const place = readRef.current?.()
    if (place) {
      setKept({ place, link })
    }
  }, [link])
  // A link followed since then wins.
  const start = kept && kept.link === link ? kept.place : null
  const handover = useMemo(() => ({ start, readRef }), [start])
  return { handover, keepPlace }
}
