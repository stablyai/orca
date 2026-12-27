import { endsSourceBreak } from './html-emphasis-delimiter'
import { inlineNodesMarkdown, LINE_BREAK_TAG, trailingLineBreaks } from './html-inline-markdown'
import { escapeFenceLikeLines } from './markdown-paragraph-escape'
import {
  BLANK_BEFORE_ATTRIBUTE,
  ITEM_BLOCKS_ATTRIBUTE,
  WRAP_INDENT_ATTRIBUTE
} from './markdown-inline-render'
import { escapeBulletRuleText } from './markdown-list-parse'

// Only a wrap break writes a newline here; an empty line between two would end the item, so it is dropped.
function itemInlineMarkdown(
  nodes: Iterable<Node>,
  skipFirstBacktick = false,
  escapeBareMarkers = false,
  escapeFirstLine = false,
  wrapOffset?: () => number
): string {
  const markdown = escapeFenceLikeLines(
    inlineNodesMarkdown(nodes, 'item')
      .replace(/\n\s*\n/g, '\n')
      .trim(),
    skipFirstBacktick,
    escapeBareMarkers,
    escapeFirstLine,
    wrapOffset
  )
  // A lone trailing <br> not from the source is the browser's invisible caret placeholder; a run of two draws an empty line.
  const trailing = trailingLineBreaks(markdown)
  return trailing.count === 1 && trailing.start > 0 && !endsSourceBreak(nodes)
    ? markdown.slice(0, trailing.start).trimEnd()
    : markdown
}

// Remove checkbox label/nested lists on clone only: live checkbox must remain, nested lists serialize at own indentation.
export function listItemText(item: Element, isTask = false, wrapOffset?: () => number): string {
  const clone = item.cloneNode(true)
  // `cloneNode` is typed as returning a `Node`; an element's deep copy is an element.
  if (!(clone instanceof Element)) {
    return ''
  }
  clone.querySelectorAll('label').forEach((label) => label.remove())
  clone.querySelectorAll('ul, ol').forEach((list) => list.remove())
  return itemInlineMarkdown(clone.childNodes, isTask, true, false, wrapOffset)
}

export const BLOCK_WRAPPER =
  /^(p|div|section|article|header|footer|aside|address|center|form|fieldset|legend|dl|dt|dd|main|nav|li|details|summary|figure|figcaption)$/i
const ITEM_BLOCK = /^(h[1-6]|blockquote|table|hr|pre)$/

function hasOwnedBlock(item: Element): boolean {
  const pending = Array.from(item.children)
  for (let node = pending.pop(); node; node = pending.pop()) {
    const tag = node.tagName.toLowerCase()
    if (ITEM_BLOCK.test(tag)) {
      return true
    }
    if (tag === 'ul' || tag === 'ol') {
      // A final list, including one in a task's content div, needs no separate block pass.
      let outer = node
      while (!outer.nextSibling && outer.parentElement && outer.parentElement !== item) {
        outer = outer.parentElement
      }
      const next = outer.nextSibling
      if (next && !(next instanceof Element && next.matches('ul, ol'))) {
        return true
      }
    }
    if (BLOCK_WRAPPER.test(tag)) {
      for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
        pending.push(child)
      }
    }
  }
  return false
}

/** An item's blocks before its nested lists, and those after each list keyed by that list. */
type ItemBlockMarkdown = { lead: string; afterList: Map<Element, string> }

function extraIndent(element: Element): string {
  const offset = element.getAttribute('data-block-indent') ?? ''
  return /^ {1,3}$/.test(offset) ? offset : ''
}

// An item's own blocks as Markdown, or null for a plain one-line item.
function listItemBlockMarkdown(
  item: Element,
  isTask: boolean,
  writeBlock: (node: Element) => string
): ItemBlockMarkdown | null {
  if (!item.hasAttribute(ITEM_BLOCKS_ATTRIBUTE) && !hasOwnedBlock(item)) {
    return null
  }
  const afterList = new Map<Element, string>()
  let list: Element | null = null
  let lead = ''
  let leadBlocks = 0
  let body = ''
  let blockCount = 0
  let droppedPlaceholder = false
  let firstParagraphNodes: Node[] | null = null
  let previous: string | null = null
  let first = ''
  const push = (markdown: string, tag: string, blank = false) => {
    if (!previous) {
      first = tag
    } else {
      if (body) {
        body += '\n'
      }
      if (
        blank ||
        (tag === 'p' && /^(p|list|blockquote|table)$/.test(previous)) ||
        (tag === 'blockquote' && previous === tag)
      ) {
        body += '\n'
      }
    }
    body += markdown
    previous = tag
    blockCount += 1
  }
  let inline: Node[] = []
  let paragraphBlank = false
  const flush = () => {
    const nodes = inline
    const markdown = itemInlineMarkdown(nodes, false, false, previous !== null)
    inline = []
    // A paragraph holding only the caret placeholder saves as nothing, as it does outside lists; an authored <br> stays.
    if (markdown && (markdown !== LINE_BREAK_TAG || endsSourceBreak(nodes))) {
      if (previous === null) {
        firstParagraphNodes = nodes
      }
      push(markdown, 'p', paragraphBlank)
    } else if (markdown === LINE_BREAK_TAG) {
      droppedPlaceholder = true
    }
    paragraphBlank = false
  }
  const endBody = () => {
    flush()
    if (!list) {
      lead = body
      leadBlocks = blockCount
    } else if (body) {
      afterList.set(list, body)
    }
    body = ''
  }
  const pending: (Node | null)[] = []
  const pushChildren = (parent: Node) => {
    for (let index = parent.childNodes.length - 1; index >= 0; index -= 1) {
      const child = parent.childNodes.item(index)
      if (child) {
        pending.push(child)
      }
    }
  }
  pushChildren(item)
  while (pending.length) {
    const node = pending.pop()
    if (!node) {
      flush()
      continue
    }
    if (node instanceof Element) {
      const tag = node.tagName.toLowerCase()
      if (tag === 'label') {
        continue
      }
      if (tag === 'ul' || tag === 'ol') {
        endBody()
        list = node
        // Blocks after a list escape as the item's later blocks, even under an empty lead.
        previous = 'list'
        continue
      }
      if (ITEM_BLOCK.test(tag)) {
        flush()
        const indent = extraIndent(node)
        const markdown = indent + indentFollowingLines(writeBlock(node), indent)
        const setext = node.hasAttribute('data-setext')
        // Keep the marker line free when the user deletes the first paragraph.
        if (!previous && (droppedPlaceholder || (tag !== 'pre' && !setext))) {
          push(LINE_BREAK_TAG, 'p')
        }
        const needsGap =
          (previous === 'p' && tag === 'hr' && /^-+$/.test(markdown.trim())) ||
          (setext && previous && /^(p|blockquote|table|list)$/.test(previous))
        push(markdown, tag, node.hasAttribute(BLANK_BEFORE_ATTRIBUTE) || Boolean(needsGap))
        continue
      }
      if (BLOCK_WRAPPER.test(tag)) {
        flush()
        paragraphBlank = node.hasAttribute(BLANK_BEFORE_ATTRIBUTE)
        pending.push(null)
        pushChildren(node)
        continue
      }
    }
    inline.push(node)
  }
  endBody()
  // The one-line writer would also read the blocks after a nested list, so it never writes such an item.
  if (!lead) {
    return afterList.size ? { lead, afterList } : null
  }
  if (leadBlocks === 1 && first === 'p') {
    return (droppedPlaceholder || afterList.size > 0) && firstParagraphNodes
      ? { lead: itemInlineMarkdown(firstParagraphNodes, isTask, true), afterList }
      : null
  }
  // The task reader cannot open a fence after the checkbox, so an empty first line holds the place.
  return { lead: isTask && first === 'pre' ? `${LINE_BREAK_TAG}\n${lead}` : lead, afterList }
}

/** An item's own lists, and any that Enter or a paste left right after it under the outer list. */
export function directNestedLists(item: Element): Element[] {
  const lists = Array.from(item.querySelectorAll('ul, ol')).filter(
    (list) =>
      list.closest('ul > li, ol > li, blockquote, table') === item &&
      !list.parentElement?.matches('ul, ol')
  )
  let next = item.nextElementSibling
  while (next && !next.matches('li')) {
    if (next.matches('ul, ol')) {
      lists.push(next)
    }
    next = next.nextElementSibling
  }
  return lists
}

// An empty task saves as a bare `- [ ]` rather than leaving trailing whitespace on its line.
function itemLine(prefix: string, text: string, isTask: boolean): string {
  return isTask && !text ? prefix.trimEnd() : prefix + text
}

// Blank separator lines stay empty; every other line after the first takes the indent.
function indentFollowingLines(text: string, indent: string): string {
  return text.replace(/\n(?=[^\n])/g, `\n${indent}`)
}

function wrappedLineIndent(item: Element, continuation: string): string {
  const offset = Number(
    item.querySelector(`br[${WRAP_INDENT_ATTRIBUTE}]`)?.getAttribute(WRAP_INDENT_ATTRIBUTE) ?? 0
  )
  return ' '.repeat(Math.max(0, continuation.length + offset))
}

// Nested lines are left as written because the reader keeps indented rule lines as items.
function escapeRuleText(marker: string, text: string, indent: string): string {
  return !indent && marker === '- ' ? escapeBulletRuleText(text) : text
}

/** Each item's number, or null for a bullet; Enter copies the number above, so a copy counts on. */
export function listItemNumbers(list: Element): (number | null)[] {
  const isTask = list.getAttribute('data-type') === 'taskList'
  const start = Number.parseInt(list.getAttribute('start') ?? '1', 10)
  let above: number | null = null
  return Array.from(list.children, (item) => {
    const source = item.getAttribute('data-list-number')
    // `||` rather than `??`: an empty attribute is no number, and the next source answers.
    const written = Number.parseInt(source || item.getAttribute('value') || '', 10)
    if (!item.matches('li') || !(isTask ? Number.isFinite(written) : list.matches('ol'))) {
      return null
    }
    const next: number = above === null ? (Number.isFinite(start) ? start : 1) : above + 1
    const copied = source && above !== null && written < next
    above = copied || !Number.isFinite(written) ? next : written
    return above
  })
}

// Children start at the parent's content column; prefer markup item number over position to keep pasted/split renumbering.
// legacyChildIndent writes older builds' two-space children under numbered items without code, for comparing saved sources.
export function listMarkdown(
  element: Element,
  writeBlock: (node: Element) => string,
  parentIndent = '',
  legacyChildIndent = false
): string {
  const indent = parentIndent + extraIndent(element)
  const tag = element.tagName.toLowerCase()
  const isTask = element.getAttribute('data-type') === 'taskList'
  const numbers = listItemNumbers(element)
  return Array.from(element.children)
    .map((item, index) => {
      if (item.tagName.toLowerCase() !== 'li') {
        return item.matches('ul, ol') && !item.matches('li ~ *')
          ? listMarkdown(item, writeBlock, indent, legacyChildIndent)
          : ''
      }
      const number = numbers[index] ?? null
      const itemMarker = number === null ? '- ' : `${number}. `
      const marker = isTask
        ? `${itemMarker}[${item.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked ? 'x' : ' '}] `
        : itemMarker
      const blockMarkdown = listItemBlockMarkdown(item, isTask, writeBlock)
      const continuation = indent + ' '.repeat(itemMarker.length)
      let wrapIndent: string | undefined
      const wrappedIndent = () => (wrapIndent ??= wrappedLineIndent(item, continuation))
      const itemText =
        blockMarkdown?.lead ??
        listItemText(item, isTask, () => wrappedIndent().length - continuation.length)
      const text = escapeRuleText(marker, itemText, indent)
      // Outside a code block only a wrap break writes a newline, so a one-line item skips the lookup.
      const followingIndent = !blockMarkdown && text.includes('\n') ? wrappedIndent() : continuation
      const line = itemLine(indent + marker, indentFollowingLines(text, followingIndent), isTask)
      const childIndent =
        legacyChildIndent && tag === 'ol' && !blockMarkdown ? `${indent}  ` : continuation
      const nested = directNestedLists(item)
        .flatMap((list, at, lists) => {
          const previous = lists[at - 1]
          const afterText = !previous || blockMarkdown?.afterList.has(previous)
          const blocks = blockMarkdown?.afterList.get(list)
          const lines = listMarkdown(list, writeBlock, childIndent, legacyChildIndent)
          // Without a blank line, a list split off past 1 reads as part of the text above it.
          const splitPastOne =
            afterText && list.parentElement === element && /^ *(?!1\.)\d/.test(lines)
          return [
            splitPastOne ? `\n${lines}` : lines,
            blocks ? indentFollowingLines(`\n${blocks}`, continuation).slice(1) : ''
          ]
        })
        .filter(Boolean)
        .join('\n')
      const gap = indent && item.hasAttribute(BLANK_BEFORE_ATTRIBUTE) ? '\n' : ''
      return gap + (nested ? `${line}\n${nested}` : line)
    })
    .filter(Boolean)
    .join('\n')
}
