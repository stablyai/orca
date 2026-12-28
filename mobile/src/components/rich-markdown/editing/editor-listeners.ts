import { emitChange } from './editor-content'
import { LIST_RUN_ATTRIBUTE } from '../serialization/markdown-inline-render'
import { bareUrlLink, isBareUrl } from '../serialization/html-emphasis-delimiter'
import { applySelectionRange, caretRangeAtPoint, focusEditor } from './editor-selection'
import { editorElement } from './editor-surface'
import { post } from '../document/host-bridge'
import { runCommand } from './editor-commands'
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

// CommonMark requires at most nine digits in an ordered marker.
const MAX_MARKER = 999_999_999

function firstListNumber(list: Element) {
  // A single numbered list can alternate plain items with tasks in separate elements.
  const run = list.getAttribute(LIST_RUN_ATTRIBUTE)
  const prior = list.previousElementSibling
  if (run && prior?.getAttribute(LIST_RUN_ATTRIBUTE) === run) {
    const last = prior.lastElementChild
    const start = Number(list.firstElementChild?.getAttribute('data-list-number'))
    if (
      last instanceof HTMLLIElement &&
      last.dataset.listNumber &&
      start > Number(last.dataset.listNumber)
    ) {
      return Math.min(MAX_MARKER, last.value + 1)
    }
  }
  return list instanceof HTMLOListElement ? list.start : 0
}

// Enter clones the row's attributes but leaves its checkbox behind. Keep source numbers for undo.
function syncEditedLists(scope: RichMarkdownEditorScope) {
  const editor = editorElement(scope)
  editor.querySelectorAll('ol, ul[data-type="taskList"]').forEach((list) => {
    const tasks = list.tagName === 'UL'
    let next = firstListNumber(list)
    let previousReset: string | undefined
    for (const item of Array.from(list.children)) {
      if (!(item instanceof HTMLLIElement)) {
        continue
      }
      if (tasks && !item.querySelector(':scope > label')) {
        item.insertAdjacentHTML(
          'afterbegin',
          '<label contenteditable="false"><input type="checkbox"></label>'
        )
        item.setAttribute('data-checked', 'false')
      }
      const raw = item.dataset.listNumber ?? item.getAttribute('value')
      if (tasks && !raw) {
        item.removeAttribute('value')
        next = 0
        previousReset = undefined
        continue
      }
      const source = raw ? Number(raw) : next
      if (!Number.isSafeInteger(source) || source < 0 || source > MAX_MARKER) {
        next = Math.min(MAX_MARKER, next + 1)
        continue
      }
      if (item.dataset.listNumber === undefined) {
        // Preserve explicit values from pasted HTML before the next Enter clones them.
        item.dataset.listNumber = raw ?? ''
        if (source < next) {
          item.dataset.listReset = String(scope.nextListReset++)
        }
      }
      const { listReset } = item.dataset
      if (listReset && (listReset === 'repeat' || listReset !== previousReset)) {
        next = source
      }
      previousReset = listReset
      const number = Math.max(source, next)
      if (item.value !== number || !item.hasAttribute('value')) {
        item.value = number
      }
      next = Math.min(MAX_MARKER, number + 1)
    }
  })
}

// An IME can select the previous word. Typing across rows uses the same input type but merges them.
function inlineEditType(event: InputEvent, editor: HTMLElement): string | undefined {
  const { inputType } = event
  const ranges = event.getTargetRanges?.()
  const range = ranges?.[0]
  if (!range) {
    return inputType === 'insertText' && editor.ownerDocument.getSelection()?.isCollapsed
      ? inputType
      : undefined
  }
  if (ranges.length !== 1) {
    return
  }
  const inText =
    range.startContainer === range.endContainer && range.startContainer.nodeType === Node.TEXT_NODE
  if (inputType === 'deleteContentBackward' || inputType === 'deleteContentForward') {
    return inText && !range.collapsed ? inputType : undefined
  }
  if (
    (range.collapsed || inText) &&
    (inputType === 'insertText' ||
      inputType === 'insertCompositionText' ||
      inputType === 'insertReplacementText')
  ) {
    return inputType
  }
}

function handleInput(scope: RichMarkdownEditorScope, event: Event, inlineType: string | undefined) {
  // Clear blur flag for checkbox too; change alone owns report because one tap raises click/input/change.
  scope.selectionDroppedOnBlur = false
  if (checkboxAt(event.target) || !scope.editable) {
    return
  }
  // A multiline commit can send several inputs for one beforeinput, with null data at a break.
  const matched = event instanceof InputEvent && event.inputType === inlineType
  const text = matched && (event.data ?? event.dataTransfer?.getData('text/plain'))
  if (!matched || (!inlineType.startsWith('delete') && (!text || /[\r\n]/.test(text)))) {
    syncEditedLists(scope)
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

/** Installed per document and taken off by `stop`. */
export function startEditorListeners(scope: RichMarkdownEditorScope) {
  const editor = editorElement(scope)
  let inlineType: string | undefined = 'insertText'
  const onBeforeInput = (event: InputEvent) => {
    inlineType = inlineEditType(event, editor)
  }
  const onInput = (event: Event) => {
    const type = inlineType
    inlineType = 'insertText'
    handleInput(scope, event, type)
  }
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
