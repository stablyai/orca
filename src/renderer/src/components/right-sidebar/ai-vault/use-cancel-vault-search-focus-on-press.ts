import { useEffect } from 'react'

/** While a vault search focus is pending, any pointer or key press cancels it. */
export function useCancelVaultSearchFocusOnPress(
  pending: boolean,
  setPending: (pending: boolean) => void
): void {
  useEffect(() => {
    if (!pending) {
      return
    }
    const cancel = (): void => setPending(false)
    document.addEventListener('pointerdown', cancel, true)
    document.addEventListener('keydown', cancel, true)
    return () => {
      document.removeEventListener('pointerdown', cancel, true)
      document.removeEventListener('keydown', cancel, true)
    }
  }, [pending, setPending])
}
