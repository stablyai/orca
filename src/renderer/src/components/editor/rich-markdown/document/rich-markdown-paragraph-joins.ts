import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { diffArrays } from 'diff'
import { createMarkdownFenceTracker } from '../../../../../../shared/markdown/markdown-fence-scanner'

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
const TASK = /^\s*[-+*] +\[[ xX]\] /
const LIST_ITEM = /^\s*(?:[-+*]|\d{1,9}[.)])(?:\s|$)/
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/

/** Lines GitHub reads as more text of the task above; the editor's reader ends the list before them. */
function readTextJoinedToTasks(source: string): Set<string> {
  const joined = new Set<string>()
  const fences = createMarkdownFenceTracker()
  let quoteDepth = 0
  let inTask = false
  let hasOpenText = false
  for (const line of source.split(/\r?\n/)) {
    const quotePrefix = QUOTE_PREFIX.exec(line)?.[0] ?? ''
    const text = line.slice(quotePrefix.length)
    const depth = quotePrefix.split('>').length
    const isIndented = /^\s/.test(text)
    if (depth > quoteDepth) {
      inTask = false
    }
    quoteDepth = depth
    if (fences.consume(text) || fences.insideFence || HEADING.test(text)) {
      inTask &&= isIndented
      hasOpenText = false
    } else if (!text.trim()) {
      hasOpenText = false
    } else if (LIST_ITEM.test(text)) {
      inTask = TASK.test(text) || (inTask && isIndented)
      hasOpenText = true
    } else {
      if (inTask && !isIndented) {
        if (hasOpenText) {
          joined.add(text)
        } else {
          inTask = false
        }
      }
      hasOpenText = true
    }
  }
  return joined
}

/** Whether `candidate` puts text right below a task where `original` had none; no parse here shows that. */
export function joinsTextToTask(original: string, candidate: string): boolean {
  const before = readTextJoinedToTasks(original)
  return [...readTextJoinedToTasks(candidate)].some((text) => !before.has(text))
}
