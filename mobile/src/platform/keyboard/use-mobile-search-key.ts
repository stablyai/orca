import { useEffect, useEffectEvent } from 'react'
import { SECOND_TAP_MS } from '../../components/motion/sheet-motion-values'
import { primaryModifierKey } from './primary-modifier-key'

type SearchKey = 'f' | 'k' | 'escape'

function matchesShortcut(event: KeyboardEvent, key: SearchKey): boolean {
  // Fall back to the physical key without stealing a different Latin shortcut on remapped layouts.
  const physical =
    key !== 'escape' && !/^[a-z]$/i.test(event.key) && event.code === `Key${key.toUpperCase()}`
  if ((event.key.toLowerCase() !== key && !physical) || event.altKey || event.shiftKey) {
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
    // RN Web stops TextInput keydowns at the React root. Listen after the terminal's capture handler.
    let field: HTMLElement | null = null
    const bindField = () => {
      field?.removeEventListener('keydown', onKey)
      const target = document.activeElement
      field =
        target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : null
      field?.addEventListener('keydown', onKey)
    }
    if (!capture) {
      bindField()
      document.addEventListener('focusin', bindField, true)
    }
    return () => {
      document.removeEventListener('keydown', onKey, capture)
      document.removeEventListener('focusin', bindField, true)
      field?.removeEventListener('keydown', onKey)
    }
  }, [enabled, key, capture])
}

// Wait for both releases so a second press that starts Ctrl+F or Ctrl+K stays a shortcut.
export function useDoubleControl(scope: string | null, focus: () => void): void {
  const invoke = useEffectEvent(focus)
  useEffect(() => {
    if (scope === null || typeof document === 'undefined') {
      return
    }
    let down: number | null = null
    let first: number | null = null
    const reset = () => {
      down = first = null
    }
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== 'Control' ||
        event.repeat ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.shiftKey ||
        event.metaKey ||
        event.altKey ||
        document.querySelector('[aria-modal="true"], [role="menu"]')
      ) {
        reset()
        return
      }
      if (event.type === 'keydown') {
        if (down !== null) {
          reset()
          return
        }
        down = event.timeStamp
        return
      }
      if (down === null || event.ctrlKey || event.timeStamp - down > SECOND_TAP_MS) {
        reset()
        return
      }
      down = null
      if (first !== null && event.timeStamp - first <= SECOND_TAP_MS) {
        reset()
        invoke()
      } else {
        first = event.timeStamp
      }
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    window.addEventListener('pointerdown', reset, true)
    window.addEventListener('blur', reset)
    document.addEventListener('visibilitychange', reset)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
      window.removeEventListener('pointerdown', reset, true)
      window.removeEventListener('blur', reset)
      document.removeEventListener('visibilitychange', reset)
    }
  }, [scope])
}
