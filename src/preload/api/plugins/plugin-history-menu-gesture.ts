let pending: { event: Event; action: string } | undefined
let consumedPointer: number | undefined

function capture(event: MouseEvent | KeyboardEvent): void {
  // Radix dispatches an untrusted click inside a real keydown or drag-release.
  if (!event.isTrusted) {
    return
  }
  if (event instanceof KeyboardEvent) {
    if (event.repeat || event.isComposing || (event.key !== 'Enter' && event.key !== ' ')) {
      return
    }
  } else if (event.type === 'pointerup') {
    consumedPointer = undefined
  } else if (event instanceof PointerEvent && event.pointerId === consumedPointer) {
    return
  }
  if (!(event.target instanceof Element)) {
    return
  }
  const item = event.target.closest('[role="menuitem"][data-plugin-history-action]')
  const action = item?.getAttribute('data-plugin-history-action')
  if (!action || item?.getAttribute('aria-disabled') === 'true') {
    return
  }
  pending = { event, action }
  setTimeout(() => {
    if (pending?.event === event) {
      pending = undefined
    }
  }, 0)
}

for (const type of ['click', 'pointerup', 'keydown'] as const) {
  globalThis.window?.addEventListener(type, capture, true)
}

export function takeHistoryMenuAction(): string {
  const gesture = pending
  pending = undefined
  if (!gesture?.event.isTrusted || gesture.event.eventPhase === Event.NONE) {
    throw new Error('Session History requires a menu selection')
  }
  if (gesture.event instanceof PointerEvent && gesture.event.type === 'pointerup') {
    consumedPointer = gesture.event.pointerId
  }
  return gesture.action
}
