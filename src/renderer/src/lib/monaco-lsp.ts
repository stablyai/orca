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
  markLspContextStale,
  markLspServerStarted,
  registerLspDocumentEntry,
  SUPPORTED_LSP_LANGUAGES,
  updateMonacoLspDocumentContent
} from './monaco-lsp-documents'
import { registerLspEditorOpener } from './monaco-lsp-navigation'
import {
  beginLspNavigationRequest,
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
            // Monaco must ask again as the user types when the server sent a partial list.
            incomplete: !Array.isArray(result) && result?.isIncomplete === true,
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
            markLspContextStale(context)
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
            markLspContextStale(context)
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
        const request = beginLspNavigationRequest(context.modelUri)
        let locations
        try {
          locations = await window.api.lsp.references({
            ...documentIdentityPayload(context),
            position: lspPosition(position),
            includeDeclaration: referenceContext.includeDeclaration
          })
        } catch {
          markLspContextStale(context)
          return []
        }
        markLspServerStarted(context)
        return token.isCancellationRequested
          ? []
          : prepareLspNavigationModels(
              monaco,
              context,
              locations,
              () => !token.isCancellationRequested && findLspModelContext(model) === context,
              (filePath) => findOpenLspNavigationModel(monaco, context, filePath),
              request
            ).catch(() => [])
      }
    })

    monaco.languages.registerDefinitionProvider(language, {
      provideDefinition: async (model, position, token) => {
        const context = findLspModelContext(model)
        try {
          if (!context || !(await ensureLatestLspDocumentContent(context))) {
            return []
          }
          const request = beginLspNavigationRequest(context.modelUri)
          const definitions = await window.api.lsp.definition({
            ...documentIdentityPayload(context),
            position: lspPosition(position)
          })
          markLspServerStarted(context)
          if (token.isCancellationRequested) {
            return []
          }
          // A preview limit or binary target is not a server failure; keep the session as is.
          return await prepareLspNavigationModels(
            monaco,
            context,
            definitions,
            () => !token.isCancellationRequested && findLspModelContext(model) === context,
            (filePath) => findOpenLspNavigationModel(monaco, context, filePath),
            request
          ).catch(() => [])
        } catch {
          if (context) {
            markLspContextStale(context)
          }
          return []
        }
      }
    })
  }
}

export function isMonacoLspLanguage(languageId: string): boolean {
  return SUPPORTED_LSP_LANGUAGES.includes(languageId)
}

export function registerMonacoLspDocument(
  monaco: Monaco,
  args: LspDocumentContext & { modelUri: string }
): () => void {
  if (!isMonacoLspLanguage(args.languageId)) {
    return () => {}
  }
  ensureMonacoLspProviders(monaco)
  return registerLspDocumentEntry(monaco, args)
}
