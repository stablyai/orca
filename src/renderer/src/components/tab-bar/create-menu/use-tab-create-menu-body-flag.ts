import { useLayoutEffect } from 'react'

// Ref-count open tab-bar create menus so CSS can target body[data-tab-create-menu-open]
// instead of evaluating a document-wide body:has(...) selector on every DOM mutation.
let openTabCreateMenuCount = 0

export function useTabCreateMenuOpenBodyFlag(open: boolean): void {
  useLayoutEffect(() => {
    if (!open || typeof document === 'undefined' || !document.body) {
      return
    }
    openTabCreateMenuCount += 1
    document.body.toggleAttribute('data-tab-create-menu-open', true)
    return () => {
      openTabCreateMenuCount = Math.max(0, openTabCreateMenuCount - 1)
      if (openTabCreateMenuCount === 0) {
        document.body?.toggleAttribute('data-tab-create-menu-open', false)
      }
    }
  }, [open])
}

export function shouldDeferTerminalFocusForMenu(): boolean {
  return (
    openTabCreateMenuCount > 0 ||
    !!globalThis.document?.activeElement?.closest('[role="menu"]:not([data-state="closed"])')
  )
}
