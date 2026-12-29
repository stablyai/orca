import { useEffect } from 'react'
import {
  readActivePerforceFile,
  runPerforceChordAction
} from '../components/right-sidebar/perforce/perforce-file-chord-actions'
import { PerforceChordDetector } from '../../../shared/perforce/perforce-file-chord'
import { getFrontOpenDialog } from '@/lib/overlay-interaction/visible-overlay'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'

/** Registers the Alt+P, Alt+E / Alt+R chords for the active Perforce file. Rendered inside the
 *  confirmation dialog provider, which asks before a revert. */
export function PerforceFileChords(): null {
  const confirm = useConfirmationDialog()
  useEffect(() => {
    const detector = new PerforceChordDetector()
    const onKeyDown = (event: KeyboardEvent): void => {
      // Why: cheap pre-check so ordinary typing never reads the store.
      // Why the dialog check: a chord must not act on the background file (e.g. revert) behind a modal.
      if (!event.altKey || getFrontOpenDialog()) {
        detector.reset()
        return
      }
      const file = readActivePerforceFile()
      const result = detector.process(
        {
          code: event.code,
          alt: event.altKey,
          control: event.ctrlKey,
          meta: event.metaKey,
          shift: event.shiftKey,
          isAutoRepeat: event.repeat
        },
        Date.now(),
        file !== null
      )
      if (!result) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (result.type === 'action' && file) {
        void runPerforceChordAction(result.action, file, confirm)
      }
    }
    // Why: capture phase, like the other global shortcuts, so editors and inputs do not swallow the keys first.
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [confirm])
  return null
}
