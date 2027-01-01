import { DOMParser, type ParseOptions, type Schema, type Slice } from '@tiptap/pm/model'
import { restorePastedCodeLines } from './rich-markdown-pasted-code-lines'

const TITLE = /^(?:h[1-6]|th)$/

/** A copied page brings its CSS; read as marks it is saved as `[++link++](url)` and `## **title**`. */
function dropPageStyles(parent: Element, parentInLink = false, parentInTitle = false): void {
  // One walk, as the selector `a [style]` climbs every ancestor: 300 ms for 1 MB of deeply nested markup.
  for (let element = parent.firstElementChild; element; element = element.nextElementSibling) {
    const inLink = parentInLink || element.localName === 'a'
    const inTitle = parentInTitle || TITLE.test(element.localName)
    if ((inLink || inTitle) && element instanceof HTMLElement && element.hasAttribute('style')) {
      const { style } = element
      if (inLink && style.textDecoration.includes('underline')) {
        style.textDecoration = style.textDecoration.replace('underline', '')
      }
      if (inTitle && /^(?:bold|[5-9])/.test(style.fontWeight)) {
        style.fontWeight = ''
      }
    }
    dropPageStyles(element, inLink, inTitle)
  }
}

/** Google Docs copies a task as an item with a role and, if its line end was selected, a picture of its box. */
function addGoogleDocsCheckboxes(root: Element): void {
  for (const item of root.querySelectorAll('li[role="checkbox"][aria-checked]')) {
    const picture = item.firstElementChild
    if (picture?.matches('img[aria-roledescription][src^="data:"]')) {
      picture.remove()
    }
    const checkbox = root.ownerDocument.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.checked = item.getAttribute('aria-checked') === 'true'
    item.prepend(checkbox)
  }
}

/** The list items with a checkbox ahead of any text. One walk, as a search per checkbox took 15 s for 1 MB. */
function findTasks(root: Element): Map<Element, HTMLInputElement> {
  const tasks = new Map<Element, HTMLInputElement>()
  const walker = root.ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
  )
  let item: HTMLElement | null = null
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (node instanceof HTMLInputElement && node.type === 'checkbox') {
      if (item?.contains(node)) {
        tasks.set(item, node)
      }
      item = null
    } else if (node instanceof HTMLElement && node.matches('li, td, th')) {
      item = node.localName === 'li' && !node.dataset.type ? node : null
    } else if (node instanceof Text && node.data.trim()) {
      item = null
    }
  }
  return tasks
}

/** A web page marks a task with a checkbox. Read as a plain item, it is saved without its tick. */
function markTasks(root: Element): void {
  const tasks = findTasks(root)
  for (const list of new Set([...tasks.keys()].map((item) => item.parentElement))) {
    if (list?.matches('ul, ol')) {
      markTaskList(list, tasks)
    }
  }
}

// The editor cannot start a list item with these.
const NOT_ITEM_TEXT = 'ul, ol, pre, blockquote, table, h1, h2, h3, h4, h5, h6, script, style'

/** Text placed directly in a list, such as a <p>, is read as a plain item, so it must not join a run of tasks. */
function isListEntry(child: Node): child is HTMLElement {
  return (
    child instanceof HTMLElement &&
    (child.localName === 'li' ||
      (!child.matches(NOT_ITEM_TEXT) &&
        !child.querySelector(NOT_ITEM_TEXT) &&
        Boolean(child.textContent?.trim())))
  )
}

function markTaskList(list: HTMLElement, tasks: ReadonlyMap<Element, HTMLInputElement>): void {
  const items = Array.from(list.children).filter(isListEntry)
  if (list.localName === 'ol' && !items.every((item) => tasks.has(item))) {
    // A numbered list that also has plain items keeps its task markers as text.
    for (const item of items) {
      const checkbox = tasks.get(item)
      checkbox?.replaceWith(checkbox.checked ? '[x] ' : '[ ] ')
    }
    return
  }
  // Some pages put a nested list beside its item, where a task list would lose it.
  for (const child of Array.from(list.children)) {
    if (child.matches('ul, ol') && child.previousElementSibling?.localName === 'li') {
      child.previousElementSibling.append(child)
    }
  }
  // The editor holds one kind of item per list, so each run of tasks gets a list of its own.
  let run = list
  let previous: Element | null = null
  for (const child of Array.from(list.childNodes)) {
    if (isListEntry(child)) {
      const checkbox = tasks.get(child)
      if (previous && tasks.has(previous) !== tasks.has(child)) {
        const next = list.ownerDocument.createElement('ul')
        run.after(next)
        run = next
      }
      if (checkbox) {
        run.dataset.type = 'taskList'
        markTask(child, checkbox.checked)
      }
      previous = child
    }
    if (run !== list) {
      run.append(child)
    }
  }
}

function markTask(item: HTMLElement, checked: boolean): void {
  item.dataset.type = 'taskItem'
  item.dataset.checked = String(checked)
  // The task rule reads only the first <div> of an item.
  const content = item.ownerDocument.createElement('div')
  while (item.firstChild) {
    content.append(item.firstChild)
  }
  item.append(content)
}

class PastedHtmlParser extends DOMParser {
  constructor(
    schema: Schema,
    private readonly softBreakParser: DOMParser
  ) {
    super(schema, DOMParser.fromSchema(schema).rules)
  }

  // ProseMirror has inlined the pasted <style> rules by now, so Office pages are covered too.
  override parseSlice(dom: Node, options?: ParseOptions): Slice {
    if (dom instanceof HTMLElement) {
      dropPageStyles(dom)
      addGoogleDocsCheckboxes(dom)
      markTasks(dom)
      restorePastedCodeLines(dom, options?.context)
    }
    // Whitespace is kept for the editor's own copies, where a "\n" is a soft break.
    return options?.preserveWhitespace
      ? this.softBreakParser.parseSlice(dom, options)
      : super.parseSlice(dom, options)
  }
}

export function createPastedHtmlParser(schema: Schema, softBreakParser: DOMParser): DOMParser {
  return new PastedHtmlParser(schema, softBreakParser)
}
