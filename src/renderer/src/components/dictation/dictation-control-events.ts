export const DICTATION_CONTROL_EVENT = 'dictation:control'

export type DictationControlAction = 'toggle' | 'start' | 'stop' | 'cancel' | 'retry'

const controlHoldIds = new WeakMap<Event, number>()

export function dispatchDictationControl(action: DictationControlAction, holdId?: number): void {
  const event = new CustomEvent<DictationControlAction>(DICTATION_CONTROL_EVENT, { detail: action })
  if (holdId !== undefined) {
    controlHoldIds.set(event, holdId)
  }
  document.dispatchEvent(event)
}

export function getDictationControlHoldId(event: Event): number | undefined {
  return controlHoldIds.get(event)
}
