import { useEffect, useState } from 'react'
import { parseKeybinding } from '#shared/keybindings/parser'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'

const HOLD_MS = 400
const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift'])

/** True once a shortcut's modifiers, and no other key, have been held for a moment. */
export function useShortcutModifierHeld(binding: string | undefined): boolean {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    const keys = binding ? parseKeybinding(binding) : null
    if (!keys || !(keys.mod || keys.meta || keys.control || keys.alt || keys.shift)) {
      return undefined
    }
    const mac = getShortcutPlatform() === 'darwin'
    const meta = keys.meta || (mac && keys.mod)
    const ctrl = keys.control || (!mac && keys.mod)
    let timer: ReturnType<typeof setTimeout> | undefined
    const release = (): void => {
      clearTimeout(timer)
      setHeld(false)
    }
    const handleKey = (event: KeyboardEvent): void => {
      if (event.repeat) {
        return
      }
      if (!MODIFIER_KEYS.has(event.key)) {
        release()
        return
      }
      if (
        event.metaKey === meta &&
        event.ctrlKey === ctrl &&
        event.altKey === keys.alt &&
        event.shiftKey === keys.shift
      ) {
        clearTimeout(timer)
        timer = setTimeout(() => setHeld(true), HOLD_MS)
      } else {
        release()
      }
    }
    window.addEventListener('keydown', handleKey, true)
    window.addEventListener('keyup', handleKey, true)
    window.addEventListener('blur', release)
    // Chromium drops the modifier's own key-up after the main process takes a chord.
    const stopConsumed = window.api.ui.onWindowShortcutConsumed(release)
    return () => {
      window.removeEventListener('keydown', handleKey, true)
      window.removeEventListener('keyup', handleKey, true)
      window.removeEventListener('blur', release)
      stopConsumed()
      release()
    }
  }, [binding])
  return held
}
