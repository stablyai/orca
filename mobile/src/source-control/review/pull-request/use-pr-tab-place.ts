import { useCallback, useRef } from 'react'
import type { PrTabScope } from './pr-tab-requests'

type PrTabPlace = {
  scrollY: number
  /** Its rows keep room for a second line, as they were drawn before the details. */
  roomyRows: boolean
  descriptionOpen: boolean
  descriptionOverflows: boolean
}

const TOP: PrTabPlace = {
  scrollY: 0,
  roomyRows: false,
  descriptionOpen: false,
  descriptionOverflows: false
}

/** How the tab was left, per PR: its body unmounts behind Changes and the dock's pushed screens. */
export function usePrTabPlace(scope: PrTabScope) {
  const kept = useRef<{ scope: PrTabScope; place: PrTabPlace } | null>(null)
  const keptPlace = useCallback(
    () => (kept.current?.scope === scope ? kept.current.place : TOP),
    [scope]
  )
  const keepPlace = useCallback(
    (change: Partial<PrTabPlace>) => {
      kept.current = { scope, place: { ...keptPlace(), ...change } }
    },
    [keptPlace, scope]
  )
  return { keptPlace, keepPlace }
}
