import * as m from 'monaco-editor'
import type { Range, TextEdit } from 'vscode-languageserver-types'
export function range(r: Range) {
  return new m.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1)
}
export function edit(e: TextEdit) {
  return { range: range(e.range), text: e.newText }
}
export function description(doc?: string | { value: string }) {
  return typeof doc === 'string' ? doc : doc?.value
}
export const kinds = m.languages.CompletionItemKind
export const kind = [
  kinds.Text,
  kinds.Text,
  kinds.Method,
  kinds.Function,
  kinds.Constructor,
  kinds.Field,
  kinds.Variable,
  kinds.Class,
  kinds.Interface,
  kinds.Module,
  kinds.Property,
  kinds.Unit,
  kinds.Value,
  kinds.Enum,
  kinds.Keyword,
  kinds.Snippet,
  kinds.Color,
  kinds.File,
  kinds.Reference,
  kinds.Folder,
  kinds.EnumMember,
  kinds.Constant,
  kinds.Struct,
  kinds.Event,
  kinds.Operator,
  kinds.TypeParameter
]
