import type { LspDiagnosticsEvent } from '../../../shared/lsp-types'
import { markerSeverity, type Monaco } from './monaco-lsp-conversions'
import { hasLspApi, listLspModelContexts, LSP_MARKER_OWNER } from './monaco-lsp-documents'
import { editorBufferPathKey } from '@/store/slices/editor/buffers/editor-buffer-identity'

let diagnosticsRegistered = false

export function registerLspDiagnostics(monaco: Monaco): void {
  if (diagnosticsRegistered || !hasLspApi()) {
    return
  }
  diagnosticsRegistered = true
  window.api.lsp.onDiagnostics((event: LspDiagnosticsEvent) => {
    const eventFilePathKey = editorBufferPathKey(event.filePath, false)
    const eventWorktreePathKey = editorBufferPathKey(event.worktreePath, false)
    for (const context of listLspModelContexts()) {
      if (
        editorBufferPathKey(context.filePath, false) !== eventFilePathKey ||
        editorBufferPathKey(context.worktreePath, false) !== eventWorktreePathKey ||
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
