import { useEffect } from 'react'
import { copyCleanSelection } from '../../../../shared/clipboard/clean-selection-copy'

/** Strips theme background and inline styles from native DOM copies while keeping semantic HTML. */
export function useCleanSelectionCopy(): void {
  useEffect(() => {
    const onCopy = (event: ClipboardEvent): void => {
      copyCleanSelection(event, document)
    }
    document.addEventListener('copy', onCopy)
    return () => {
      document.removeEventListener('copy', onCopy)
    }
  }, [])
}
