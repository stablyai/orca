// A right-panel row's actions stay in the accessibility tree while hidden, so each is named for its row
// ("Pause Morning digest", "More Morning digest"): its own label, then the row's bare name.
import { createContext, useContext, useId, useLayoutEffect, useRef } from 'react'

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

/**
 * The action's ref. An action that turns disabled while it has focus (Pause while it saves) would drop
 * focus to the page a frame later; focus moves to its row's name first, so the user stays on the row.
 */
export function useRowActionKeepsFocus(
  disabled: boolean
): React.RefObject<HTMLButtonElement | null> {
  const ref = useRef<HTMLButtonElement | null>(null)
  useLayoutEffect(() => {
    const button = ref.current
    if (disabled && button && button.ownerDocument.activeElement === button) {
      button.closest('[data-bot-panel-row]')?.querySelector<HTMLElement>('button')?.focus()
    }
  }, [disabled])
  return ref
}
