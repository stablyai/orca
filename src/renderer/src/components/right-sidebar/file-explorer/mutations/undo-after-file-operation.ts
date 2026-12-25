import { useCallback } from 'react'
import {
  useConfirmationDialog,
  type ConfirmationDialogContextValue
} from '@/components/dismiss/confirmation/confirmation-dialog-context'

const MODIFIER_KEYS = new Set(['Alt', 'Control', 'Meta', 'Shift'])

let awaitedPress: AbortController | null = null

/** Closing or rebuilding the changed file's tab moves focus, but the user's next Undo still means the file. */
export function awaitUndoAfterFileOperation(): void {
  awaitedPress?.abort()
  const wait = new AbortController()
  awaitedPress = wait
  const end = (event: Event): void => {
    // Undo itself starts with a modifier, and a held key is not a new press.
    if (event instanceof KeyboardEvent && (event.repeat || MODIFIER_KEYS.has(event.key))) {
      return
    }
    wait.abort()
  }
  const options = { capture: true, signal: wait.signal }
  window.addEventListener('keydown', end, options)
  window.addEventListener('pointerdown', end, options)
  // Presses in a browser page or another app never reach this window.
  window.addEventListener('blur', (event) => event.target instanceof Node || wait.abort(), options)
}

/** Whether the user has pressed nothing since their last file operation. */
export function isAwaitingUndoAfterFileOperation(): boolean {
  return awaitedPress !== null && !awaitedPress.signal.aborted
}

/** Asks before a file operation; the answer is itself a press, so Undo is awaited from there. */
export function useFileOperationConfirmation(): ConfirmationDialogContextValue {
  const confirm = useConfirmationDialog()
  return useCallback(
    async (options) => {
      const confirmed = await confirm(options)
      if (confirmed) {
        awaitUndoAfterFileOperation()
      }
      return confirmed
    },
    [confirm]
  )
}
