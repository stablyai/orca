import type { LspDiagnosticsEvent } from '../../../shared/lsp-types'
import { markerSeverity, type Monaco } from './monaco-lsp-conversions'
import { hasLspApi, listLspModelContexts, LSP_MARKER_OWNER } from './monaco-lsp-documents'

let diagnosticsRegistered = false

export function registerLspDiagnostics(monaco: Monaco): void {
  if (diagnosticsRegistered || !hasLspApi()) {
    return
  }
  diagnosticsRegistered = true
  window.api.lsp.onDiagnostics((event: LspDiagnosticsEvent) => {
    for (const context of listLspModelContexts()) {
      if (
        context.filePath !== event.filePath ||
        context.worktreePath !== event.worktreePath ||
        context.languageId !== event.languageId ||
        (context.connectionId ?? undefined) !== (event.connectionId ?? undefined) ||
        (context.runtimeEnvironmentId ?? undefined) !== (event.runtimeEnvironmentId ?? undefined)
      ) {
        continue
      }
      const model = monaco.editor.getModel(monaco.Uri.parse(context.modelUri))
      if (!model) {
        continue
      }
      monaco.editor.setModelMarkers(
        model,
        LSP_MARKER_OWNER,
        event.diagnostics.map((diagnostic) => ({
          severity: markerSeverity(monaco, diagnostic.severity),
          message: diagnostic.message,
          source: diagnostic.source ?? 'LSP',
          code: diagnostic.code === undefined ? undefined : String(diagnostic.code),
          startLineNumber: diagnostic.range.start.line + 1,
          startColumn: diagnostic.range.start.character + 1,
          endLineNumber: diagnostic.range.end.line + 1,
          endColumn: diagnostic.range.end.character + 1
        }))
      )
    }
  })
}
