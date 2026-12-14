import { JSONWorker } from 'monaco-editor/esm/vs/language/json/jsonWorker.js'

// VS Code's JSONC files whose tools accept comments; bare settings.json/keybindings.json stay strict because Claude Code and Orca parse them as plain JSON.
const JSONC_MODEL_PATH =
  /(?:\.jsonc|(?:^|[/\\])(?:[jt]sconfig(?:[.-][^/\\]*)?\.json|\.vscode[/\\][^/\\]+\.json|\.?devcontainer\.json|\.eslintrc(?:\.json)?|\.babelrc(?:\.json)?|babel\.config\.json|\.jshintrc|typedoc\.json))$/i
const DIFF_MODEL_URI = /^(?:diff|diff-section):/i

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function extractLogicalPathFromUri(uri: string): string {
  if (uri.startsWith('diff:')) {
    // Monaco serializes path colons as `%3A`; decode before splitting `diff:<side>:<owner>:<key>`.
    const parts = safeDecode(uri.slice('diff:'.length)).split(':')
    const rawKey = parts[2] ?? ''
    const decoded = safeDecode(rawKey.replace(/~([0-9a-fA-F]{2})/g, '%$1'))
    return decoded.replace(/:(?:original|modified)(?::.*)?$/i, '')
  }
  if (uri.startsWith('diff-section:')) {
    const parts = safeDecode(uri.slice('diff-section:'.length)).split(':')
    return safeDecode(parts[1] ?? '')
  }
  return safeDecode(uri)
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
