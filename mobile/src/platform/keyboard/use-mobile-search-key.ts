import { useEffect, useEffectEvent } from 'react'
import { primaryModifierKey } from './primary-modifier-key'

type SearchKey = 'f' | 'k' | 'escape'

function matchesShortcut(event: KeyboardEvent, key: SearchKey): boolean {
  if (event.key.toLowerCase() !== key || event.altKey || event.shiftKey) {
    return false
  }
  if (key === 'escape') {
    return !event.metaKey && !event.ctrlKey
  }
  return primaryModifierKey() === 'Meta'
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey
}

export function useMobileSearchKey(
  key: SearchKey,
  open: (() => void) | null,
  capture = true
): void {
  const invoke = useEffectEvent(() => open?.())
  const enabled = open !== null
  useEffect(() => {
    if (!enabled || typeof document === 'undefined') {
      return
    }
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        !matchesShortcut(event, key) ||
        document.querySelector('[aria-modal="true"], [role="menu"]')
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        invoke()
      }
    }
    document.addEventListener('keydown', onKey, capture)
    return () => document.removeEventListener('keydown', onKey, capture)
  }, [enabled, key, capture])
}
