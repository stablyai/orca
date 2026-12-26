import { emitChange } from './editor-content'
import { bareUrlLink, isBareUrl } from '../serialization/html-emphasis-delimiter'
import { applySelectionRange, caretRangeAtPoint, focusEditor } from './editor-selection'
import { editorElement } from './editor-surface'
import { post } from '../document/host-bridge'
import { drawsContent, runCommand } from './editor-commands'
import type { RichMarkdownEditorScope } from '../document/document-scope'

/** What the event landed on, for a target that may be a text node or nothing at all. */
function closestFrom(target: EventTarget | null, selector: string): Element | null {
  return target instanceof Element ? target.closest(selector) : null
}

function checkboxAt(target: EventTarget | null): HTMLInputElement | null {
  const input = closestFrom(target, 'input[type="checkbox"]')
  return input instanceof HTMLInputElement ? input : null
}

/** The markup carries the tick, because it is what the next serialization reads. */
function mirrorCheckedState(input: HTMLInputElement) {
  const item = input.closest('li')
  if (item) {
    item.setAttribute('data-checked', input.checked ? 'true' : 'false')
  }
}

// The engine leaves a list only from an item it finds empty, and a checkbox counts as content.
function handleBeforeInput(scope: RichMarkdownEditorScope, event: InputEvent) {
  const caret = scope.getSelection()?.anchorNode
  const item = (caret instanceof Element ? caret : caret?.parentElement)?.closest('li')
  if (event.inputType === 'insertParagraph' && scope.editable && item && !drawsContent(item)) {
    item.querySelector(':scope > label')?.remove()
  }
}

function handleInput(scope: RichMarkdownEditorScope, event: Event) {
  // Clear blur flag for checkbox too; change alone owns report because one tap raises click/input/change.
  scope.selectionDroppedOnBlur = false
  if (checkboxAt(event.target) || !scope.editable) {
    return
  }
  emitChange(scope)
}

function handleChange(scope: RichMarkdownEditorScope, event: Event) {
  const input = checkboxAt(event.target)
  if (input) {
    if (!scope.editable) {
      event.preventDefault()
      return
    }
    mirrorCheckedState(input)
  }
  if (scope.editable) {
    emitChange(scope)
  }
}

function handleClick(scope: RichMarkdownEditorScope, event: MouseEvent) {
  const link = closestFrom(event.target, 'a[href]')
  if (link) {
    event.preventDefault()
    const url = isBareUrl(link) ? bareUrlLink(link) : (link.getAttribute('href') ?? '')
    post(scope, { type: 'openLink', url })
    return
  }
  if (!checkboxAt(event.target)) {
    if (!scope.editable) {
      return
    }
    // Why: a task-list label forwards its click to the checkbox, so refocusing here would steal it and re-open the keyboard.
    const uneditable = closestFrom(event.target, '[contenteditable="false"]')
    if (uneditable && uneditable !== editorElement(scope)) {
      return
    }
    scope.selectionDroppedOnBlur = false
    if (scope.getDocument().activeElement === editorElement(scope)) {
      return
    }
    // Why: refocusing after a dismissal otherwise types at the stale caret, not where the user tapped.
    const caret = caretRangeAtPoint(scope, event.clientX, event.clientY)
    focusEditor(scope)
    if (caret && editorElement(scope).contains(caret.commonAncestorContainer)) {
      applySelectionRange(scope, caret)
    }
    return
  }
  // change owns checkbox tick/report; click only refuses toggle for read-only document.
  if (!scope.editable) {
    event.preventDefault()
  }
}

function handleKeydown(scope: RichMarkdownEditorScope, event: KeyboardEvent) {
  // Both modifiers, because the same document runs under a Mac keyboard and a Windows one.
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'b') {
    event.preventDefault()
    void runCommand(scope, 'bold')
  }
}

/** The listeners the surface carries, installed per document and taken off by `stop`. */
export function startEditorListeners(scope: RichMarkdownEditorScope) {
  const editor = editorElement(scope)
  const onBeforeInput = (event: InputEvent) => handleBeforeInput(scope, event)
  const onInput = (event: Event) => handleInput(scope, event)
  const onChange = (event: Event) => handleChange(scope, event)
  const onClick = (event: MouseEvent) => handleClick(scope, event)
  const onKeydown = (event: KeyboardEvent) => handleKeydown(scope, event)
  editor.addEventListener('beforeinput', onBeforeInput)
  editor.addEventListener('input', onInput)
  editor.addEventListener('change', onChange)
  editor.addEventListener('click', onClick)
  editor.addEventListener('keydown', onKeydown)
  scope.removeEditorListeners = () => {
    editor.removeEventListener('beforeinput', onBeforeInput)
    editor.removeEventListener('input', onInput)
    editor.removeEventListener('change', onChange)
    editor.removeEventListener('click', onClick)
    editor.removeEventListener('keydown', onKeydown)
  }
}

export function stopEditorListeners(scope: RichMarkdownEditorScope) {
  scope.removeEditorListeners?.()
  scope.removeEditorListeners = null
}
