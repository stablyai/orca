import type { PhysicalModifierToken } from '../../../../shared/keybindings/types'

export const DICTATION_CONTROL_EVENT = 'dictation:control'
export const DICTATION_HOLD_START_EVENT = 'dictation:hold-start'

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
  document.addEventListener(DICTATION_CONTROL_EVENT, handle)
  return () => document.removeEventListener(DICTATION_CONTROL_EVENT, handle)
}

export function dispatchDictationHoldStart(modifier: PhysicalModifierToken): void {
  document.dispatchEvent(
    new CustomEvent<{ modifier: PhysicalModifierToken }>(DICTATION_HOLD_START_EVENT, {
      detail: { modifier }
    })
  )
}

export function readDictationHoldStartModifier(event: Event): PhysicalModifierToken | null {
  if (
    !(event instanceof CustomEvent) ||
    typeof event.detail !== 'object' ||
    event.detail === null
  ) {
    return null
  }
  const modifier: unknown = Reflect.get(event.detail, 'modifier')
  if (modifier === 'Alt' || modifier === 'Cmd' || modifier === 'Ctrl' || modifier === 'Shift') {
    return modifier
  }
  return null
}
