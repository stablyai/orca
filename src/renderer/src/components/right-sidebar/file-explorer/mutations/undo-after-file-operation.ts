import { useCallback } from 'react'
import {
  useConfirmationDialog,
  type ConfirmationDialogContextValue
} from '@/lib/confirmation/confirmation-dialog-context'
import { getRunningFileExplorerOpMark } from '@/lib/files/explorer/fileExplorerUndoRedo'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'

const MODIFIER_KEYS = new Set(['Alt', 'Control', 'Meta', 'Shift'])

const waitEndingPresses = new WeakSet<Event>()

let awaitedPress: AbortController | null = null
// If the awaited operation fails, Undo must not reach the ones before it.
let awaitedMark = 0

/** Closing or rebuilding the changed file's tab moves focus, but the user's next Undo still means the file. */
export function awaitUndoAfterFileOperation(): void {
  awaitedPress?.abort()
  const wait = new AbortController()
  awaitedPress = wait
  awaitedMark = getRunningFileExplorerOpMark()
  const end = (event: Event): void => {
    // Undo itself starts with a modifier, and a held key is not a new press.
    if (event instanceof KeyboardEvent && (event.repeat || MODIFIER_KEYS.has(event.key))) {
      return
    }
    waitEndingPresses.add(event)
    wait.abort()
  }
  // First, because an owner that claims its shortcut hides the press from every later listener.
  addAppKeyListener('keydown', end, { first: true })
  const options = { capture: true, signal: wait.signal }
  window.addEventListener('pointerdown', end, options)
  // Presses in a browser page or another app never reach this window.
  window.addEventListener('blur', (event) => event.target instanceof Node || wait.abort(), options)
  // Main swallows Cmd+V and window shortcuts before the page sees a keydown.
  const unsubscribes = [
    () => removeAppKeyListener('keydown', end),
    window.api.ui.onAppMenuPaste(() => wait.abort()),
    window.api.ui.onWindowShortcutConsumed(() => wait.abort())
  ]
  wait.signal.addEventListener('abort', () => unsubscribes.forEach((unsubscribe) => unsubscribe()))
}

/** The history mark Undo must stay above, or null once the user pressed something else since. */
export function getAwaitedUndoMark(event: KeyboardEvent): number | null {
  return waitEndingPresses.has(event) || awaitedPress?.signal.aborted === false ? awaitedMark : null
}

/** Undo must not reach older operations behind the dialog, so it is awaited only after a yes. */
export function useFileOperationConfirmation(): ConfirmationDialogContextValue {
  const confirm = useConfirmationDialog()
  return useCallback(
    async (options) => {
      awaitedPress?.abort()
      const confirmed = await confirm(options)
      if (confirmed) {
        awaitUndoAfterFileOperation()
      }
      return confirmed
    },
    [confirm]
  )
}
