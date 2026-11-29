import { useEffect } from 'react'
import { toast } from 'sonner'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Toaster } from '../../ui/sonner'
import { showOsc52ClipboardNoteView, type Osc52ClipboardNoteView } from './osc52-clipboard-toast'

function NoteFrame({ view }: { view: Osc52ClipboardNoteView }): React.JSX.Element {
  useEffect(() => {
    showOsc52ClipboardNoteView({ ...view, duration: Number.POSITIVE_INFINITY })
    return () => {
      toast.dismiss()
    }
  }, [view])
  return (
    <>
      <div className="h-[180px]" />
      <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
    </>
  )
}

const retry = (): void => {}

function noteFixture(view: Osc52ClipboardNoteView) {
  return defineFixture({ width: 480, render: () => <NoteFrame view={view} /> })
}

/** B: a copy the user just made did not land. */
export const copyFailed = noteFixture({
  kind: 'failed',
  onRetry: retry,
  forceSelectModifier: '⌥',
  copyShortcut: '⌘C'
})

/** B′: Windows could not read the text back. */
export const copyUnconfirmed = noteFixture({
  kind: 'unconfirmed',
  onRetry: retry,
  forceSelectModifier: 'Shift',
  copyShortcut: 'Ctrl+Shift+C'
})

/** C: Copy again also failed. */
export const retryFailed = noteFixture({
  kind: 'retryFailed',
  forceSelectModifier: '⌥',
  copyShortcut: '⌘C'
})

/** C with the copy shortcut unbound. */
export const retryFailedUnbound = noteFixture({
  kind: 'retryFailed',
  forceSelectModifier: 'Shift',
  copyShortcut: null
})

/** Web client: the browser needs a click. */
export const webNeedsClick = noteFixture({
  kind: 'web',
  onRetry: retry,
  forceSelectModifier: '⌥',
  copyShortcut: '⌘C'
})
