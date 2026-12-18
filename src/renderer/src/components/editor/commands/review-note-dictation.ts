import { useAppStore } from '@/store/index'
import { dispatchDictationControl } from '../../dictation/dictation-control-events'
import { isDictationUnderway } from '../../dictation/dictation-session-machine'
import { showDictationDisabledToast } from '../../dictation/dictation-toasts'

export function focusReviewNoteDraft(container: ParentNode | null): void {
  container?.querySelector<HTMLTextAreaElement>('textarea[data-review-note-draft]')?.focus()
}

function isNoteInput(element: EventTarget | null): element is HTMLTextAreaElement {
  return element instanceof HTMLTextAreaElement && element.hasAttribute('data-review-note-draft')
}

export function dictateReviewNote(event: KeyboardEvent, open: () => boolean): boolean {
  if (event.repeat || event.isComposing) {
    return true
  }
  const { settings, dictationState } = useAppStore.getState()
  if (isNoteInput(event.target) && event.target === document.activeElement) {
    if (settings?.voice?.enabled || dictationState !== 'idle') {
      dispatchDictationControl('toggle')
    } else {
      showDictationDisabledToast()
    }
    return true
  }
  if (isDictationUnderway(dictationState)) {
    dispatchDictationControl('stop')
    return true
  }
  if (!settings?.voice?.enabled) {
    showDictationDisabledToast()
    return true
  }
  if (dictationState !== 'idle' || !(event.target instanceof Element)) {
    return false
  }

  // Monaco mounts inline drafts in a separate React root. Wait for the draft, never dictate into the editor.
  const pane = event.target.closest('.pane-card') ?? document
  const controller = new AbortController()
  const options = { capture: true, signal: controller.signal }
  const cancel = (): void => controller.abort()
  document.addEventListener(
    'focusin',
    (focus) => {
      cancel()
      if (
        isNoteInput(focus.target) &&
        pane.contains(focus.target) &&
        focus.target === document.activeElement
      ) {
        dispatchDictationControl('start')
      }
    },
    options
  )
  document.addEventListener('pointerdown', cancel, options)
  document.addEventListener('keydown', cancel, options)
  const timeout = window.setTimeout(cancel, 1000)
  controller.signal.addEventListener('abort', () => window.clearTimeout(timeout))
  const handled = open()
  if (!handled) {
    cancel()
  }
  return handled
}
