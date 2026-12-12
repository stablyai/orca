import { JSONWorker } from 'monaco-editor/esm/vs/language/json/jsonWorker.js'

// VS Code's JSON-with-comments files: the .jsonc extension and TypeScript's tsconfig/jsconfig family.
const JSONC_MODEL_PATH = /(?:\.jsonc|(?:^|[/\\])[jt]sconfig(?:[.-][^/\\]*)?\.json)$/i
const DIFF_MODEL_URI = /^(?:diff|diff-section):/i

function extractLogicalPathFromUri(uri: string): string {
  if (uri.startsWith('diff:')) {
    // diff:<side>:<encodedOwnerKey>:<encodedKey> where `/` is `~2F` and `:original:`/`:modified:` may follow.
    const parts = uri.split(':')
    const rawKey = parts[3] ?? ''
    try {
      const decoded = decodeURIComponent(rawKey.replace(/~([0-9a-fA-F]{2})/g, '%$1'))
      return decoded.replace(/:(?:original|modified)(?::.*)?$/i, '')
    } catch {
      return rawKey
    }
  }
  if (uri.startsWith('diff-section:')) {
    const parts = uri.split(':')
    const rawKey = parts[2] ?? ''
    try {
      return decodeURIComponent(rawKey)
    } catch {
      return rawKey
    }
  }
  try {
    return decodeURIComponent(uri)
  } catch {
    return uri
  }
}

/** Monaco applies one JSON diagnostics setting to every model; JSONC models get VS Code's JSONC severities. */
export class JsoncAwareJSONWorker extends JSONWorker {
  override async doValidation(
    uri: string
  ): Promise<{ code?: number | string; severity?: number; message?: string }[]> {
    const isDiff = DIFF_MODEL_URI.test(uri)
    const isJsonc = JSONC_MODEL_PATH.test(extractLogicalPathFromUri(uri))
    if (!isJsonc && !isDiff) {
      return super.doValidation(uri)
    }
    const document = this._getTextDocument(uri)
    if (!document) {
      return []
    }
    const jsonDocument = this._languageService.parseJSONDocument(document)
    return this._languageService.doValidation(document, jsonDocument, {
      ...this._languageSettings,
      ...(isJsonc ? { comments: 'ignore', trailingCommas: 'warning' } : {}),
      // Diff views use synthetic `diff:`/`diff-section:` URIs that cannot resolve relative local `$schema` files.
      ...(isDiff ? { schemaRequest: 'ignore' } : {})
    })
  }
}
