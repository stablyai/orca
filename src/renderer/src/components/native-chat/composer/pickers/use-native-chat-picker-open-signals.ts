import { useEffect, useRef } from 'react'
import type { ComposerAutocomplete } from '#shared/native-chat/input/composer/native-chat-composer-autocomplete'

/** Tells the owner about each menu opening, and whether a menu is open now. */
export function useNativeChatPickerOpenSignals(args: {
  autocomplete: ComposerAutocomplete
  dismissalContext: string
  onPickerOpened?: () => void
  onPickerDemand?: (open: boolean) => void
}): void {
  const { autocomplete, dismissalContext, onPickerOpened, onPickerDemand } = args
  const lastOpenKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (autocomplete.mode !== 'slash') {
      lastOpenKeyRef.current = null
      return
    }
    const openKey = `${dismissalContext}:${autocomplete.triggerKey}`
    if (lastOpenKeyRef.current !== openKey) {
      lastOpenKeyRef.current = openKey
      onPickerOpened?.()
    }
  }, [autocomplete, dismissalContext, onPickerOpened])

  const menuOpen = autocomplete.mode === 'slash'
  useEffect(() => {
    onPickerDemand?.(menuOpen)
    return () => onPickerDemand?.(false)
  }, [dismissalContext, menuOpen, onPickerDemand])
}
