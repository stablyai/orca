// A right-panel row's actions stay in the accessibility tree while hidden, so each is named for its row
// ("Pause Morning digest", "More Morning digest"): its own label, then the row's bare name.
import { createContext, useContext, useId } from 'react'

/** The id of the row's bare name; null outside a row. */
export const BotRowNameId = createContext<string | null>(null)

/** An action's `aria-labelledby` and the hidden label it points at; nothing outside a row. */
export function useRowActionName(label: string): {
  labelledBy: string | undefined
  labelNode: React.ReactNode
} {
  const nameId = useContext(BotRowNameId)
  const labelId = useId()
  return nameId
    ? {
        labelledBy: `${labelId} ${nameId}`,
        labelNode: (
          <span id={labelId} hidden>
            {label}
          </span>
        )
      }
    : { labelledBy: undefined, labelNode: null }
}
