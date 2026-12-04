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

export type TextDocumentSyncCapabilities = { change: TextDocumentSyncKind; openClose: boolean }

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

// Servers may send a lowercase drive letter (file:///c:/...); fold it so both spellings hit one document.
export function lspDocumentKey(filePath: string): string {
  return lspPathToUri(filePath).replace(
    /^file:\/\/\/([A-Za-z]):/,
    (_, drive: string) => `file:///${drive.toLowerCase()}:`
  )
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

function toSyncKind(value: unknown): TextDocumentSyncKind {
  return value === 2 ? 2 : value === 1 ? 1 : 0
}

/** The numeric form implies open/close notifications; the object form only sends them when openClose is true. */
export function extractTextDocumentSync(initializeResult: unknown): TextDocumentSyncCapabilities {
  if (!isRecord(initializeResult) || !isRecord(initializeResult.capabilities)) {
    return { change: 1, openClose: true }
  }
  const sync = initializeResult.capabilities.textDocumentSync
  if (typeof sync === 'number') {
    return { change: toSyncKind(sync), openClose: true }
  }
  if (isRecord(sync)) {
    return { change: toSyncKind(sync.change), openClose: sync.openClose === true }
  }
  return { change: 1, openClose: true }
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
): { uri: string; version?: number; diagnostics: LspDiagnostic[] } | null {
  if (!isRecord(value) || typeof value.uri !== 'string') {
    return null
  }
  const diagnostics = Array.isArray(value.diagnostics) ? value.diagnostics.filter(isDiagnostic) : []
  const version = typeof value.version === 'number' ? value.version : undefined
  return { uri: value.uri, ...(version !== undefined ? { version } : {}), diagnostics }
}

export function parseWorkspaceConfigurationItemCount(value: unknown): number {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return 0
  }
  return value.items.length
}
