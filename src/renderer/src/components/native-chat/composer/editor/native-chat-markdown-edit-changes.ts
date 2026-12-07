import { diffArrays } from 'diff'
import type { MarkdownTextEdit } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-line-edits'
import type { MarkdownFormatEdit } from './native-chat-markdown-line-prefix'

// Markers are tokens of their own, so adding one beside a word never rewrites the word.
const TOKENS = /\n|[^\S\n]+|[*~`[\]()|#>\\]|[^\s*~`[\]()|#>\\]+/g

/** The smallest text changes that make `edit`, so what it leaves alone, pills included, stays put. */
export function markdownTextEdit(text: string, edit: MarkdownFormatEdit): MarkdownTextEdit {
  const selection = { start: edit.selectionStart, end: edit.selectionEnd }
  // A removal says which text goes: comparing cannot tell two alike rows or cells apart.
  if (edit.changes) {
    return { changes: edit.changes, selection }
  }
  const changes: MarkdownTextEdit['changes'] = []
  const parts = diffArrays(
    text.slice(edit.from, edit.to).match(TOKENS) ?? [],
    edit.insert.match(TOKENS) ?? []
  )
  let offset = edit.from
  let open: MarkdownTextEdit['changes'][number] | null = null
  for (const part of parts) {
    const value = part.value.join('')
    if (!part.added && !part.removed) {
      offset += value.length
      open = null
      continue
    }
    if (!open) {
      open = { from: offset, to: offset, text: '' }
      changes.push(open)
    }
    if (part.removed) {
      offset += value.length
      open.to = offset
    } else {
      open.text += value
    }
  }
  return { changes, selection }
}
