import type { OnMount } from '@monaco-editor/react'
import type { IDisposable, editor, languages } from 'monaco-editor'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import {
  getMarkdownDocCompletionContext,
  getMarkdownDocCompletionMatches,
  getMarkdownSourceDocCompletionTarget
} from '../../markdown/documents/markdown-doc-completions'
import { getMarkdownDocumentIndex } from '../../markdown/documents/markdown-doc-links'

type MonacoApi = Parameters<OnMount>[1]

let provider: IDisposable | null = null
let providerMonaco: MonacoApi = null
type ModelCompletionDocuments = {
  owners: Map<symbol, MarkdownDocument[]>
  documents: MarkdownDocument[]
}

let documentsByModel = new WeakMap<editor.ITextModel, ModelCompletionDocuments>()

export function ensureMarkdownDocCompletionProvider(monaco: MonacoApi): void {
  // Re-register when Monaco is recreated; the old provider belongs to the previous instance.
  if (provider && providerMonaco === monaco) {
    return
  }
  if (provider) {
    provider.dispose()
    documentsByModel = new WeakMap()
  }
  providerMonaco = monaco

  provider = monaco.languages.registerCompletionItemProvider('markdown', {
    triggerCharacters: ['['],
    provideCompletionItems(model, position) {
      const line = model.getLineContent(position.lineNumber)
      const context = getMarkdownDocCompletionContext(line.slice(0, position.column - 1))
      if (!context) {
        return { suggestions: [] }
      }

      const documents = documentsByModel.get(model)?.documents ?? []
      const hasClosingBrackets = line.startsWith(']]', position.column - 1)
      const range = {
        startLineNumber: position.lineNumber,
        startColumn: position.column - context.partial.length,
        endLineNumber: position.lineNumber,
        endColumn: position.column
      }

      const matches = getMarkdownDocCompletionMatches(documents, context.partial)
      if (matches.length === 0) {
        return { suggestions: [] }
      }
      const index = getMarkdownDocumentIndex(documents)
      const pathPrefix = context.partial.includes('/') ? context.partial.toLowerCase() : null
      const suggestions: languages.CompletionItem[] = []
      for (const { document, filterText } of matches) {
        const target = getMarkdownSourceDocCompletionTarget(document, index)
        if (target !== null) {
          // Monaco filters the whole replacement range, including any folder prefix.
          const path = document.relativePath
          const matchText =
            pathPrefix === null
              ? filterText
              : path.toLowerCase().startsWith(pathPrefix)
                ? path
                : path.normalize('NFC')
          suggestions.push({
            label: document.name,
            filterText: matchText,
            kind: monaco.languages.CompletionItemKind.File,
            detail: document.relativePath,
            insertText: target + (hasClosingBrackets ? '' : ']]'),
            range
          })
        }
      }
      return { suggestions }
    }
  })
}

export function setMarkdownDocCompletionDocuments(
  model: editor.ITextModel,
  documents: MarkdownDocument[],
  owner: symbol
): void {
  const entry = documentsByModel.get(model) ?? { owners: new Map(), documents }
  entry.owners.delete(owner)
  entry.owners.set(owner, documents)
  entry.documents = documents
  documentsByModel.set(model, entry)
}

export function clearMarkdownDocCompletionDocuments(model: editor.ITextModel, owner: symbol): void {
  const entry = documentsByModel.get(model)
  if (!entry?.owners.delete(owner)) {
    return
  }
  if (entry.owners.size === 0) {
    documentsByModel.delete(model)
    return
  }
  // Closing the latest supplier restores the newest catalog still owned by a mounted pane.
  for (const documents of entry.owners.values()) {
    entry.documents = documents
  }
}
