import { isTextEntryElement } from '@/lib/text-input/ime/terminal-ime-input-context-refresh'

/** Whether keys typed into `element` enter text, however it got focus. */
export function takesTyping(element: HTMLElement | null): element is HTMLElement {
  // Monaco types into a plain div through EditContext.
  return isTextEntryElement(element) || element?.matches('.native-edit-context') === true
}
