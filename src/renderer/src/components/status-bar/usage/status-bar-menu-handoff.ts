import { useRef } from 'react'

export const OPTIONS_MENU_ATTR = { 'data-usage-options-menu': '' } as const

// Status bar triggers import these without loading ProviderDetailsMenu's panels.
export function isUsageDialogTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[data-slot="dialog-content"], [data-slot="dialog-overlay"]') !== null
  )
}

/** Portaled usage header popovers (options and machine picker) sit outside the usage menu's DOM. */
export function isUsageOptionsMenuTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-usage-options-menu]') !== null
}

export function useStatusBarMenuFocusHandoff(): {
  reset: () => void
  onPointerDownOutside: () => void
  onCloseAutoFocus: (event: Event) => void
} {
  const skipCloseAutoFocusRef = useRef(false)
  return {
    reset: () => {
      skipCloseAutoFocusRef.current = false
    },
    onPointerDownOutside: () => {
      skipCloseAutoFocusRef.current = true
    },
    onCloseAutoFocus: (event) => {
      if (!skipCloseAutoFocusRef.current) {
        return
      }
      skipCloseAutoFocusRef.current = false
      // Why: Radix trigger restoration steals the first click from surfaces such as xterm.
      event.preventDefault()
    }
  }
}
