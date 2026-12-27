import { useEffect, useRef } from 'react'

/** Render after items that load into an open menu, so a menu opened by keyboard starts on the first. */
export function DropdownMenuLateItemsFocus(): React.JSX.Element {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const menu = ref.current?.closest('[role="menu"]')
    if (menu && menu === document.activeElement) {
      // Radix enters the items only when the menu takes focus, which came before they loaded. It still ignores pointer opens.
      menu.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    }
  }, [])
  return <span ref={ref} hidden />
}
