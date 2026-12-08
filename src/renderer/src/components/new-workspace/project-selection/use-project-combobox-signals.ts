// The project field's outside nudges, kept out of ProjectCombobox: a stopped Create focuses it
// quietly (no path tooltip), and "Choose a GitHub repository" opens it at the cloud-only section.
import { useEffect } from 'react'
import type React from 'react'
import { useOpenOnSignal } from '../ProjectComboboxCloudSection'

export function useProjectComboboxSignals(
  {
    focusSignal,
    openSignal,
    inputRef,
    quietFocus
  }: {
    focusSignal: number
    openSignal: number
    inputRef: React.RefObject<HTMLInputElement | null>
    quietFocus: React.MutableRefObject<boolean>
  },
  onOpenSignal: () => void
): void {
  useEffect(() => {
    if (focusSignal > 0) {
      quietFocus.current = true
      inputRef.current?.focus()
    }
  }, [focusSignal, inputRef, quietFocus])
  useOpenOnSignal(openSignal, () => {
    inputRef.current?.focus()
    onOpenSignal()
  })
}
