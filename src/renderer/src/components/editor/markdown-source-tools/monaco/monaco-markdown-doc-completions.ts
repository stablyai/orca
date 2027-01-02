import type { OnMount } from '@monaco-editor/react'
import type { IDisposable, Position, editor } from 'monaco-editor'
import { MARKDOWN_LANGUAGE_IDS } from '@/lib/monaco-languages/register-markdown'
import type { MarkdownDocument } from '#shared/file-listing/file-document'
import {
  getMarkdownDocCompletionContext,
  getMarkdownDocCompletionMatches
} from '../../markdown/documents/markdown-doc-completions'
import { markMarkdownDocumentListUsed } from '../../markdown/documents/markdown-document-list-use'
import { getMarkdownDocCompletionTarget } from '../../markdown/documents/markdown-doc-links'

type MonacoApi = Parameters<OnMount>[1]

let provider: IDisposable | null = null
let providerMonaco: MonacoApi = null
type ModelCompletionDocuments = {
  owners: Map<symbol, MarkdownDocument[]>
  documents: MarkdownDocument[]
}

// Monaco does not update an open list, so wait for the relist replacing a stale one, but not for a hung one.
const RELIST_WAIT_MS = 1_000
const relistWaits = new WeakMap<MarkdownDocument[], { done: Promise<void>; end: () => void }>()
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

  provider = monaco.languages.registerCompletionItemProvider(MARKDOWN_LANGUAGE_IDS, {
    triggerCharacters: ['['],
    async provideCompletionItems(model: editor.ITextModel, position: Position) {
      const line = model.getLineContent(position.lineNumber)
      const context = getMarkdownDocCompletionContext(line.slice(0, position.column - 1))
      if (!context) {
        return { suggestions: [] }
      }

      let documents = documentsByModel.get(model)?.documents ?? []
      if (markMarkdownDocumentListUsed(documents)) {
        await waitForRelist(documents)
        documents = documentsByModel.get(model)?.documents ?? []
      }
      const hasClosingBrackets = line.startsWith(']]', position.column - 1)
      const range = {
        startLineNumber: position.lineNumber,
        startColumn: position.column - context.partial.length,
        endLineNumber: position.lineNumber,
        endColumn: position.column
      }

      return {
        // Ask again on the next key while the relist still runs.
        incomplete: markMarkdownDocumentListUsed(documents),
        suggestions: getMarkdownDocCompletionMatches(documents, context.partial).map(
          ({ document, filterText }, index) => ({
            label: document.name,
            // Monaco re-sorts equal matches by plain label unless each item carries its rank.
            sortText: String(index).padStart(6, '0'),
            filterText,
            kind: monaco.languages.CompletionItemKind.File,
            detail: document.relativePath,
            insertText:
              getMarkdownDocCompletionTarget(document, document.name) +
              (hasClosingBrackets ? '' : ']]'),
            range
          })
        )
      }
    }
  })
}

/** Every request for one list shares one wait, so a slow relist delays suggestions only once. */
function waitForRelist(documents: MarkdownDocument[]): Promise<void> {
  let wait = relistWaits.get(documents)
  if (!wait) {
    const { promise, resolve } = Promise.withResolvers<void>()
    wait = { done: promise, end: resolve }
    relistWaits.set(documents, wait)
    setTimeout(resolve, RELIST_WAIT_MS)
  }
  return wait.done
}

export function setMarkdownDocCompletionDocuments(
  model: editor.ITextModel,
  documents: MarkdownDocument[],
  owner: symbol
): void {
  const entry = documentsByModel.get(model) ?? { owners: new Map(), documents }
  const replaced = entry.documents
  entry.owners.delete(owner)
  entry.owners.set(owner, documents)
  entry.documents = documents
  documentsByModel.set(model, entry)
  if (replaced !== documents) {
    relistWaits.get(replaced)?.end()
  }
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
