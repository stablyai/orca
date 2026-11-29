import { fileURLToPath, pathToFileURL } from 'node:url'
import type {
  LspCompletionItem,
  LspCompletionResult,
  LspDiagnostic,
  LspHover,
  LspLocation,
  LspPosition,
  LspRange
} from '../../shared/lsp-types'

export type TextDocumentSyncKind = 0 | 1 | 2

type HoverContentEntry =
  | string
  | { kind: string; value: string }
  | { language: string; value: string }

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function lspPathToUri(filePath: string): string {
  return pathToFileURL(filePath).toString()
}

export function lspUriToPath(uri: string): string {
  const parsed = new URL(uri)
  const isWindowsFileUri =
    process.platform === 'win32' || parsed.hostname !== '' || /^\/[A-Za-z]:/.test(parsed.pathname)
  return fileURLToPath(uri, { windows: isWindowsFileUri })
}

export function endPosition(text: string): LspPosition {
  const lines = text.split(/\r\n|\r|\n/)
  return {
    line: lines.length - 1,
    character: lines.at(-1)?.length ?? 0
  }
}

export function extractTextDocumentSyncKind(initializeResult: unknown): TextDocumentSyncKind {
  if (!isRecord(initializeResult) || !isRecord(initializeResult.capabilities)) {
    return 1
  }
  const sync = initializeResult.capabilities.textDocumentSync
  if (typeof sync === 'number') {
    return sync === 2 ? 2 : sync === 1 ? 1 : 0
  }
  if (isRecord(sync)) {
    return sync.change === 2 ? 2 : sync.change === 1 ? 1 : 0
  }
  return 1
}

export function buildInitializeParams(
  rootPath: string,
  initializationOptions?: Record<string, unknown>
): Record<string, unknown> {
  const rootUri = lspPathToUri(rootPath)
  return {
    processId: process.pid,
    ...(initializationOptions ? { initializationOptions } : {}),
    rootUri,
    workspaceFolders: [
      {
        uri: rootUri,
        name: rootPath.split(/[\\/]/).pop() || rootPath
      }
    ],
    capabilities: {
      textDocument: {
        synchronization: {
          didSave: true,
          dynamicRegistration: false
        },
        completion: {
          completionItem: {
            snippetSupport: true,
            documentationFormat: ['markdown', 'plaintext']
          }
        },
        hover: {
          contentFormat: ['markdown', 'plaintext']
        },
        references: { dynamicRegistration: false },
        definition: {
          linkSupport: true
        },
        publishDiagnostics: {
          relatedInformation: false
        }
      },
      workspace: {
        workspaceFolders: true,
        configuration: true
      }
    }
  }
}

function isPosition(value: unknown): value is LspPosition {
  return isRecord(value) && typeof value.line === 'number' && typeof value.character === 'number'
}

function isRange(value: unknown): value is LspRange {
  return isRecord(value) && isPosition(value.start) && isPosition(value.end)
}

function isCompletionItem(value: unknown): value is LspCompletionItem {
  return isRecord(value) && typeof value.label === 'string'
}

export function parseCompletionResult(value: unknown): LspCompletionResult | null {
  if (Array.isArray(value)) {
    return value.filter(isCompletionItem)
  }
  if (isRecord(value) && Array.isArray(value.items)) {
    return {
      ...(typeof value.isIncomplete === 'boolean' ? { isIncomplete: value.isIncomplete } : {}),
      items: value.items.filter(isCompletionItem)
    }
  }
  return null
}

function isHoverContentEntry(value: unknown): value is HoverContentEntry {
  if (typeof value === 'string') {
    return true
  }
  if (!isRecord(value) || typeof value.value !== 'string') {
    return false
  }
  return typeof value.kind === 'string' || typeof value.language === 'string'
}

export function parseHoverResult(value: unknown): LspHover | null {
  if (!isRecord(value)) {
    return null
  }
  const { contents, range } = value
  if (isHoverContentEntry(contents)) {
    return isRange(range) ? { contents, range } : { contents }
  }
  if (Array.isArray(contents)) {
    const entries = contents.filter(isHoverContentEntry)
    return isRange(range) ? { contents: entries, range } : { contents: entries }
  }
  return null
}

function normalizeLocation(value: unknown): LspLocation[] {
  if (!isRecord(value)) {
    return []
  }
  if (typeof value.targetUri === 'string') {
    const range = isRange(value.targetSelectionRange)
      ? value.targetSelectionRange
      : isRange(value.targetRange)
        ? value.targetRange
        : null
    return range ? [{ uri: value.targetUri, range }] : []
  }
  if (typeof value.uri === 'string' && isRange(value.range)) {
    return [{ uri: value.uri, range: value.range }]
  }
  return []
}

export function parseLocationsResult(value: unknown): LspLocation[] {
  if (!value) {
    return []
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => normalizeLocation(item))
  }
  return normalizeLocation(value)
}

function isDiagnostic(value: unknown): value is LspDiagnostic {
  return isRecord(value) && isRange(value.range) && typeof value.message === 'string'
}

export function parsePublishDiagnosticsParams(
  value: unknown
): { uri: string; diagnostics: LspDiagnostic[] } | null {
  if (!isRecord(value) || typeof value.uri !== 'string') {
    return null
  }
  const diagnostics = Array.isArray(value.diagnostics) ? value.diagnostics.filter(isDiagnostic) : []
  return { uri: value.uri, diagnostics }
}

export function parseWorkspaceConfigurationItemCount(value: unknown): number {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return 0
  }
  return value.items.length
}
