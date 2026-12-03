import type * as monacoTypes from 'monaco-editor'
import type {
  LspCompletionItem,
  LspCompletionResult,
  LspHover,
  LspPosition,
  LspRange
} from '../../../shared/lsp-types'

export type Monaco = Pick<
  typeof monacoTypes,
  'Range' | 'Uri' | 'MarkerSeverity' | 'languages' | 'editor'
>

export function lspPosition(position: monacoTypes.Position): LspPosition {
  return {
    line: position.lineNumber - 1,
    character: position.column - 1
  }
}

export function monacoRange(monaco: Monaco, range: LspRange): monacoTypes.Range {
  return new monaco.Range(
    range.start.line + 1,
    range.start.character + 1,
    range.end.line + 1,
    range.end.character + 1
  )
}

export function markerSeverity(
  monaco: Monaco,
  severity: number | undefined
): monacoTypes.MarkerSeverity {
  if (severity === undefined) {
    return monaco.MarkerSeverity.Warning
  }
  switch (severity) {
    case 1:
      return monaco.MarkerSeverity.Error
    case 2:
      return monaco.MarkerSeverity.Warning
    case 3:
      return monaco.MarkerSeverity.Info
    case 4:
      return monaco.MarkerSeverity.Hint
    default:
      return monaco.MarkerSeverity.Warning
  }
}

export function completionKind(
  monaco: Monaco,
  kind: number | undefined
): monacoTypes.languages.CompletionItemKind {
  const k = monaco.languages.CompletionItemKind
  if (kind === undefined) {
    return k.Text
  }
  switch (kind) {
    case 1:
      return k.Text
    case 2:
      return k.Method
    case 3:
      return k.Function
    case 4:
      return k.Constructor
    case 5:
      return k.Field
    case 6:
      return k.Variable
    case 7:
      return k.Class
    case 8:
      return k.Interface
    case 9:
      return k.Module
    case 10:
      return k.Property
    case 11:
      return k.Unit
    case 12:
      return k.Value
    case 13:
      return k.Enum
    case 14:
      return k.Keyword
    case 15:
      return k.Snippet
    case 16:
      return k.Color
    case 17:
      return k.File
    case 18:
      return k.Reference
    case 19:
      return k.Folder
    case 20:
      return k.EnumMember
    case 21:
      return k.Constant
    case 22:
      return k.Struct
    case 23:
      return k.Event
    case 24:
      return k.Operator
    case 25:
      return k.TypeParameter
    default:
      return k.Text
  }
}

/** Plaintext must render literally inside Monaco's markdown hover. */
function plaintextToMarkdown(value: string): string {
  return value.replace(/[\\`*_{}[\]()#+\-.!|<>~]/g, '\\$&').replace(/\n/g, '\n\n')
}

export function documentationToMarkdown(
  documentation: LspCompletionItem['documentation'] | undefined
): string | monacoTypes.IMarkdownString | undefined {
  if (!documentation) {
    return undefined
  }
  if (typeof documentation === 'string') {
    return documentation
  }
  // Monaco renders plain string documentation as text, so markdown needs the markdown shape.
  return documentation.kind === 'markdown' ? { value: documentation.value } : documentation.value
}

export function hoverContents(hover: LspHover | null): monacoTypes.IMarkdownString[] {
  if (!hover) {
    return []
  }
  const raw = Array.isArray(hover.contents) ? hover.contents : [hover.contents]
  return raw.flatMap((entry) => {
    if (typeof entry === 'string') {
      return entry ? [{ value: entry }] : []
    }
    if ('language' in entry) {
      return [{ value: `\`\`\`${entry.language}\n${entry.value}\n\`\`\`` }]
    }
    if (!entry.value) {
      return []
    }
    return [{ value: entry.kind === 'plaintext' ? plaintextToMarkdown(entry.value) : entry.value }]
  })
}

export function completionItems(result: LspCompletionResult | null): LspCompletionItem[] {
  if (!result) {
    return []
  }
  return Array.isArray(result) ? result : result.items
}

export function completionInsertText(item: LspCompletionItem): string {
  return item.textEdit?.newText ?? item.insertText ?? item.label
}

export function completionRange(
  monaco: Monaco,
  item: LspCompletionItem,
  fallbackRange: monacoTypes.Range
): monacoTypes.languages.CompletionItem['range'] {
  const textEdit = item.textEdit
  if (!textEdit) {
    return fallbackRange
  }
  if ('insert' in textEdit) {
    return {
      insert: monacoRange(monaco, textEdit.insert),
      replace: monacoRange(monaco, textEdit.replace)
    }
  }
  return monacoRange(monaco, textEdit.range)
}

export function additionalTextEdits(
  monaco: Monaco,
  item: LspCompletionItem
): monacoTypes.languages.TextEdit[] | undefined {
  return item.additionalTextEdits?.map((edit) => ({
    range: monacoRange(monaco, edit.range),
    text: edit.newText
  }))
}
