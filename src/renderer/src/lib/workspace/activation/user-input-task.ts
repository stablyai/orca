import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'

const INPUT_EVENTS = ['pointerdown', 'pointerup', 'click', 'dblclick', 'auxclick', 'drop'] as const

let inInputTask = false

/** Whether the running code is still in the task of the user's own click, key press or drop. */
export function isInUserInputTask(): boolean {
  return inInputTask
}

export function installUserInputTaskTracking(): () => void {
  const note = (event: Event): void => {
    if (!event.isTrusted || inInputTask) {
      return
    }
    inInputTask = true
    // Not window.event: menus and palettes select through nested events of their own.
    setTimeout(() => {
      inInputTask = false
    })
  }
  const options = { capture: true, passive: true }
  for (const type of INPUT_EVENTS) {
    window.addEventListener(type, note, options)
  }
  addAppKeyListener('keydown', note, { first: true })
  return () => {
    for (const type of INPUT_EVENTS) {
      window.removeEventListener(type, note, options)
    }
    removeAppKeyListener('keydown', note)
  }
}
