import { useRef } from 'react'
import { DropdownMenuItem } from './dropdown-menu'
import { Input } from './input'

const MENU_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'

function focusAdjacentMenuItem(from: HTMLElement, step: 1 | -1): void {
  const menu = from.closest('[role="menu"]')
  const item = from.closest<HTMLElement>(MENU_ITEM_SELECTOR)
  if (!menu || !item) {
    return
  }
  const items = Array.from(menu.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)).filter(
    (candidate) => !candidate.hasAttribute('data-disabled')
  )
  items[items.indexOf(item) + step]?.focus()
}

/** Keep search reachable as a menu row and return to neighboring items with the arrow keys. */
export function MenuSearchField({
  label,
  value,
  onChange
}: {
  label: string
  value: string
  onChange: (value: string) => void
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <DropdownMenuItem
      onSelect={(event) => event.preventDefault()}
      onFocus={(event) => {
        if (event.target === event.currentTarget) {
          inputRef.current?.focus()
        }
      }}
    >
      <Input
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={label}
        aria-label={label}
        className="h-7"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            event.stopPropagation()
            return
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            event.stopPropagation()
            focusAdjacentMenuItem(event.currentTarget, event.key === 'ArrowDown' ? 1 : -1)
            return
          }
          // Why: letters, Space and Enter belong to the input, not the menu's typeahead or select.
          if (event.key !== 'Escape' && event.key !== 'Tab') {
            event.stopPropagation()
          }
        }}
      />
    </DropdownMenuItem>
  )
}
