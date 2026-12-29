export const DICTATION_CONTROL_EVENT = 'dictation:control'

export type DictationControlAction = 'toggle' | 'start' | 'stop' | 'cancel' | 'retry'

export function dispatchDictationControl(action: DictationControlAction): void {
  document.dispatchEvent(
    new CustomEvent<DictationControlAction>(DICTATION_CONTROL_EVENT, { detail: action })
  )
}

export function listenForDictationSetup(start: () => void): () => void {
  const handle = (event: Event): void => {
    if (event instanceof CustomEvent && (event.detail === 'start' || event.detail === 'toggle')) {
      start()
    }
  }
  const unsubscribe = window.api.ui.onDictationKeyDown(start)
  document.addEventListener(DICTATION_CONTROL_EVENT, handle)
  return () => {
    unsubscribe()
    document.removeEventListener(DICTATION_CONTROL_EVENT, handle)
  }
}
