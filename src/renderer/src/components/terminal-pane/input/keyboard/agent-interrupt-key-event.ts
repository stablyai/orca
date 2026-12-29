import { isPlainCtrlC, type XtermBypassEvent } from './xterm-bypass-policy'

export function isPlainEscapeKeyEvent(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'repeat'>
): boolean {
  return (
    event.key === 'Escape' &&
    !event.repeat &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey
  )
}

export function isCtrlCKeyEvent(event: XtermBypassEvent): boolean {
  return !event.repeat && isPlainCtrlC(event)
}
