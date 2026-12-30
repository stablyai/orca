import { isTextEntryElement } from '@/lib/text-input/ime/terminal-ime-input-context-refresh'

/** Whether keys typed into `element` enter text, however it got focus. */
export function takesTyping(element: HTMLElement | null): element is HTMLElement {
  // Monaco types into a plain div through EditContext.
  if (isTextEntryElement(element) || element?.matches('.native-edit-context') === true) {
    return true
  }
  // Number fields take typed digits but never IME composition, so isTextEntryElement omits them.
  return element instanceof HTMLInputElement && element.type === 'number'
}
