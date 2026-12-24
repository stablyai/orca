import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { diffArrays } from 'diff'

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
