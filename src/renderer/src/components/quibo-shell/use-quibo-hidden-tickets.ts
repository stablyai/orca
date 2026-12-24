import { useCallback, useMemo, useState } from 'react'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { readHiddenTickets, saveHiddenTickets, type HiddenTickets } from './quibo-ticket-visibility'

/** Which tickets Tasks and Pipeline leave out, as last chosen for this organisation on this device. */
export function useQuiboHiddenTickets(
  organisation: Pick<QuiboOrgSummary, 'id' | 'stableId'> | null
): [HiddenTickets, (hidden: HiddenTickets) => void] {
  const key = organisation ? (organisation.stableId ?? organisation.id) : ''
  const [chosen, setChosen] = useState<Readonly<Record<string, HiddenTickets>>>({})
  const saved = useMemo(() => readHiddenTickets(key), [key])
  const change = useCallback(
    (hidden: HiddenTickets) => {
      setChosen((last) => ({ ...last, [key]: hidden }))
      saveHiddenTickets(key, hidden)
    },
    [key]
  )
  return [chosen[key] ?? saved, change]
}
