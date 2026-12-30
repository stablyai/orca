import type { JSONContent } from '@tiptap/core'
import { nestMarksAroundCode } from './rich-markdown-code-emphasis'

export function prepareCodeText(text: string): string {
  const runs = text.match(/`+/g)
  const edge = /^`|`$/.test(text)
  if (!edge && !/^\s|\s$/.test(text) && !runs?.includes('`')) {
    return text
  }

  // Tiptap adds one backtick on each side and moves outer whitespace outside the mark.
  const lengths = new Set(runs?.map((run) => run.length))
  let width = 2
  while (lengths.has(width)) {
    width++
  }
  const ticks = '`'.repeat(width - 1)
  const pad = edge || (text.startsWith(' ') && text.endsWith(' ') && /[^ ]/.test(text)) ? ' ' : ''
  return ticks + pad + text + pad + ticks
}

export function prepareMarkdownCodeSpans(node: JSONContent): void {
  if (node.type === 'text' && node.text) {
    const code = node.marks?.find((mark) => mark.type === 'code')
    if (code) {
      node.text = prepareCodeText(node.text)
      const outerMarks = node.marks?.filter((mark) => mark !== code)
      if (outerMarks?.length) {
        // A change of link or emphasis must also close the code span in this temporary serialization document.
        code.attrs = { ...code.attrs, outerMarks: JSON.stringify(outerMarks) }
      }
    }
  }
  if (node.content) {
    nestMarksAroundCode(node.content)
    node.content.forEach(prepareMarkdownCodeSpans)
  }
}
