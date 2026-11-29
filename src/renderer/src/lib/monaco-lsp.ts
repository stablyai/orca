import type { LspDocumentContext } from '../../../shared/lsp-types'
import {
  additionalTextEdits,
  completionInsertText,
  completionItems,
  completionKind,
  completionRange,
  documentationToMarkdown,
  hoverContents,
  lspPosition,
  monacoRange,
  type Monaco
} from './monaco-lsp-conversions'
import { registerLspDiagnostics } from './monaco-lsp-diagnostics'
import { registerLspStartupNotice } from './monaco-lsp-startup-notice'
import {
  documentIdentityPayload,
  ensureLatestLspDocumentContent,
  findLspModelContext,
  findOpenLspNavigationModel,
  markLspContextUnavailable,
  markLspServerStarted,
  registerLspDocumentEntry,
  SUPPORTED_LSP_LANGUAGES,
  updateMonacoLspDocumentContent
} from './monaco-lsp-documents'
import { registerLspEditorOpener } from './monaco-lsp-navigation'
import {
  getLspNavigationModelContext,
  prepareLspNavigationModels
} from './monaco-lsp-navigation-models'

let providersRegistered = false

export { updateMonacoLspDocumentContent }

export function ensureMonacoLspProviders(monaco: Monaco): void {
  registerLspDiagnostics(monaco)
  registerLspStartupNotice()
  if (providersRegistered) {
    return
  }
  providersRegistered = true
  registerLspEditorOpener(
    monaco,
    (model) => findLspModelContext(model) ?? getLspNavigationModelContext(model)
  )

  for (const language of SUPPORTED_LSP_LANGUAGES) {
    monaco.languages.registerCompletionItemProvider(language, {
      triggerCharacters: ['.', ':', '"', "'", '/', '<'],
      provideCompletionItems: async (model, position) => {
        const context = findLspModelContext(model)
        try {
          if (!context || !(await ensureLatestLspDocumentContent(context))) {
            return { suggestions: [] }
          }
          const result = await window.api.lsp.completion({
            ...documentIdentityPayload(context),
            position: lspPosition(position)
          })
          markLspServerStarted(context)
          const range = model.getWordUntilPosition(position)
          const replaceRange = new monaco.Range(
            position.lineNumber,
            range.startColumn,
            position.lineNumber,
            range.endColumn
          )
          return {
            suggestions: completionItems(result).map((item) => ({
              label: item.label,
              kind: completionKind(monaco, item.kind),
              detail: item.detail,
              documentation: documentationToMarkdown(item.documentation),
              insertText: completionInsertText(item),
              insertTextRules:
                item.insertTextFormat === 2
                  ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                  : undefined,
              sortText: item.sortText,
              filterText: item.filterText,
              range: completionRange(monaco, item, replaceRange),
              additionalTextEdits: additionalTextEdits(monaco, item)
            }))
          }
        } catch {
          if (context) {
            markLspContextUnavailable(context)
          }
          return { suggestions: [] }
        }
      }
    })

    monaco.languages.registerHoverProvider(language, {
      provideHover: async (model, position) => {
        const context = findLspModelContext(model)
        try {
          if (!context || !(await ensureLatestLspDocumentContent(context))) {
            return null
          }
          const hover = await window.api.lsp.hover({
            ...documentIdentityPayload(context),
            position: lspPosition(position)
          })
          markLspServerStarted(context)
          const contents = hoverContents(hover)
          return contents.length === 0
            ? null
            : {
                contents,
                range: hover?.range ? monacoRange(monaco, hover.range) : undefined
              }
        } catch {
          if (context) {
            markLspContextUnavailable(context)
          }
          return null
        }
      }
    })

    monaco.languages.registerReferenceProvider(language, {
      provideReferences: async (model, position, referenceContext, token) => {
        const context = findLspModelContext(model)
        if (
          !context ||
          token.isCancellationRequested ||
          !(await ensureLatestLspDocumentContent(context))
        ) {
          return []
        }
        const locations = await window.api.lsp.references({
          ...documentIdentityPayload(context),
          position: lspPosition(position),
          includeDeclaration: referenceContext.includeDeclaration
        })
        markLspServerStarted(context)
        return token.isCancellationRequested
          ? []
          : prepareLspNavigationModels(
              monaco,
              context,
              locations,
              () => !token.isCancellationRequested && findLspModelContext(model) === context,
              (filePath) => findOpenLspNavigationModel(monaco, context, filePath)
            )
      }
    })

    monaco.languages.registerDefinitionProvider(language, {
      provideDefinition: async (model, position) => {
        const context = findLspModelContext(model)
        try {
          if (!context || !(await ensureLatestLspDocumentContent(context))) {
            return []
          }
          const definitions = await window.api.lsp.definition({
            ...documentIdentityPayload(context),
            position: lspPosition(position)
          })
          markLspServerStarted(context)
          return await prepareLspNavigationModels(
            monaco,
            context,
            definitions,
            () => findLspModelContext(model) === context,
            (filePath) => findOpenLspNavigationModel(monaco, context, filePath)
          )
        } catch {
          if (context) {
            markLspContextUnavailable(context)
          }
          return []
        }
      }
    })
  }
}

export function registerMonacoLspDocument(
  monaco: Monaco,
  args: LspDocumentContext & { modelUri: string }
): () => void {
  if (!SUPPORTED_LSP_LANGUAGES.includes(args.languageId)) {
    return () => {}
  }
  ensureMonacoLspProviders(monaco)
  return registerLspDocumentEntry(monaco, args)
}
