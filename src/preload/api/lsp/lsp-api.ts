import type {
  LspCompletionResult,
  LspDiagnosticsEvent,
  LspDocumentChange,
  LspDocumentContext,
  LspDocumentIdentity,
  LspHover,
  LspLocation,
  LspReferenceRequestContext,
  LspRequestContext,
  LspServerStatus,
  LspStartupFailureEvent
} from '../../../shared/lsp-types'

export type LspApi = {
  getStatus: (args: LspDocumentIdentity) => Promise<LspServerStatus>
  retryServer: (args: LspDocumentIdentity) => Promise<void>
  openDocument: (args: LspDocumentContext) => Promise<LspServerStatus>
  changeDocument: (args: LspDocumentChange) => Promise<void>
  closeDocument: (args: Omit<LspDocumentChange, 'content'>) => Promise<void>
  completion: (args: LspRequestContext) => Promise<LspCompletionResult | null>
  hover: (args: LspRequestContext) => Promise<LspHover | null>
  definition: (args: LspRequestContext) => Promise<LspLocation[]>
  references: (args: LspReferenceRequestContext) => Promise<LspLocation[]>
  getStats: () => Promise<{ activeSessions: number; sessions: Record<string, unknown>[] }>
  onDiagnostics: (callback: (event: LspDiagnosticsEvent) => void) => () => void
  onStartupFailure: (callback: (event: LspStartupFailureEvent) => void) => () => void
}
