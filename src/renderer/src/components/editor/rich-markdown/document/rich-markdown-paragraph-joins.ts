import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { diffArrays } from 'diff'
import { HEADING_OR_BREAK_LINE, HTML_BLOCK_TAG } from '#shared/markdown/markdown-code-span-scanner'
import { createMarkdownFenceTracker } from '#shared/markdown/markdown-fence-scanner'

type ParagraphLine = { text: string; startsParagraph: boolean }

function readParagraphLines(document: ProseMirrorNode): ParagraphLine[] {
  const lines: ParagraphLine[] = []
  document.descendants((node) => {
    if (node.type.name === 'paragraph') {
      const texts = node.textBetween(0, node.content.size, '', '\ufffc').split('\n')
      lines.push(...texts.map((text, index) => ({ text, startsParagraph: index === 0 })))
    }
  })
  return lines
}

/** Whether `candidate` puts lines in one paragraph where `original` ended a paragraph at that place. */
export function joinsParagraphs(original: ProseMirrorNode, candidate: ProseMirrorNode): boolean {
  const originalLines = readParagraphLines(original)
  const candidateLines = readParagraphLines(candidate)
  const changes = diffArrays(originalLines, candidateLines, {
    comparator: (before, after) => before.text === after.text,
    maxEditLength: 256
  })
  if (!changes) {
    return true
  }
  // The line starts since the last kept line, up to and including the next kept one.
  let before: boolean[] = []
  let now: boolean[] = []
  let originalIndex = 0
  let candidateIndex = 0
  for (const change of changes) {
    for (let count = 0; count < change.count; count++) {
      if (!change.added) {
        before.push(originalLines[originalIndex++].startsParagraph)
      }
      if (!change.removed) {
        now.push(candidateLines[candidateIndex++].startsParagraph)
      }
      if (!change.added && !change.removed) {
        if (dropsParagraphStart(before, now)) {
          return true
        }
        before = []
        now = []
      }
    }
  }
  return dropsParagraphStart(before, now)
}

function dropsParagraphStart(before: boolean[], now: boolean[]): boolean {
  if (before.length === now.length) {
    return before.some((starts, index) => starts && !now[index])
  }
  return now.some((starts, index) => {
    const isFirst = index === 0 && now.length > 1
    const isLast = index === now.length - 1 && index > 0
    return !starts && (isFirst ? before[0] : isLast ? before.at(-1) : before.includes(true))
  })
}

const QUOTE_PREFIX = /^(?:[ \t]*> ?)*/
const TASK = /^\s*[-+*] +\[[ xX/-]\] /
const LIST_ITEM = /^\s*(?:[-+*]|\d{1,9}[.)])(?:\s|$)/
// marked ends a list item at any such line, also at `#12` and `<https://…>`, which open no block on GitHub.
const ENDS_ITEM = /^\s*(?:#|<[a-z].*>)/i
const HTML_BLOCK = new RegExp(`^\\s*</?(?:${HTML_BLOCK_TAG})(?:[\\s/>]|$)`, 'i')
// Opens raw HTML only where no paragraph is open.
const LONE_TAG = /^\s*<\/?[a-z][a-z\d-]*(?:\s[^<>]*)?\/?>\s*$/i

/** Lines GitHub keeps in the list item or raw HTML above, or out of an empty item, unlike the editor's reader. */
function readMisplacedText(source: string): Set<string> {
  const misplaced = new Set<string>()
  const fences = createMarkdownFenceTracker()
  let quoteDepth = 0
  // Text left of this column belongs to the item above only while its paragraph is open.
  let itemIndent = 0
  let inTask = false
  let inHtml = false
  let hasOpenText = false
  let afterBlankLine = true
  // marked ends the item below such a line too.
  let afterHash = false
  // GitHub ends an item without text at a blank line.
  let emptyItem: { indent: number; ended: boolean } | null = null
  for (const line of source.split(/\r?\n/)) {
    const quotes = QUOTE_PREFIX.exec(line)?.[0].match(/[ \t]*> ?/g) ?? []
    // Raw HTML reads a deeper `>` as text.
    const depth: number = inHtml ? Math.min(quotes.length, quoteDepth) : quotes.length
    const text = line.slice(quotes.slice(0, depth).join('').length)
    const indent = text.length - text.trimStart().length
    if (depth > quoteDepth) {
      itemIndent = 0
    }
    inHtml &&= depth === quoteDepth && indent >= itemIndent && text.trim() !== ''
    const leavesQuote = depth < quoteDepth
    quoteDepth = depth
    const item = LIST_ITEM.exec(text)
    if (text.trim()) {
      if (emptyItem?.ended && indent > emptyItem.indent) {
        misplaced.add(text)
      }
      emptyItem = item?.[0].trim() === text.trim() ? { indent, ended: false } : null
    } else if (emptyItem) {
      emptyItem.ended = true
    }
    if (inHtml) {
      if (!text.trimStart().startsWith('<')) {
        misplaced.add(text)
      }
    } else if (fences.consume(text) || fences.insideFence || HEADING_OR_BREAK_LINE.test(text)) {
      itemIndent = Math.min(itemIndent, indent)
      hasOpenText = false
    } else if (!text.trim()) {
      hasOpenText = false
    } else if (HTML_BLOCK.test(text) || (!hasOpenText && LONE_TAG.test(text))) {
      itemIndent = Math.min(itemIndent, indent)
      inHtml = true
      hasOpenText = false
    } else if (item) {
      inTask = TASK.test(text) || (inTask && indent > 0)
      itemIndent = item[0].length
      const itemText = text.slice(item[0].length)
      hasOpenText = !HEADING_OR_BREAK_LINE.test(itemText)
      afterHash = itemText.startsWith('#')
    } else {
      if (hasOpenText) {
        if (indent < itemIndent && (inTask || afterHash || ENDS_ITEM.test(text))) {
          misplaced.add(text)
        }
      } else {
        // marked keeps such a line in the quote or item above, GitHub only below open text.
        if (!afterBlankLine && (leavesQuote || indent < itemIndent)) {
          misplaced.add(text)
        }
        itemIndent = Math.min(itemIndent, indent)
      }
      hasOpenText = true
      afterHash = text.trimStart().startsWith('#')
    }
    afterBlankLine = !text.trim()
  }
  return misplaced
}

/** Whether GitHub puts text of `candidate` in another block than the editor does, where `original` did not. */
export function misplacesText(original: string, candidate: string): boolean {
  const before = readMisplacedText(original)
  return [...readMisplacedText(candidate)].some((text) => !before.has(text))
}
