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

type Validation = ReturnType<JSONWorker['doValidation']>

/** Monaco applies one JSON diagnostics setting to every model; JSONC models get VS Code's JSONC severities. */
export class JsoncAwareJSONWorker extends JSONWorker {
  private readonly manifests = new Map<string, { latest: Validation; pending: number }>()

  // Monaco publishes each result by URI, even if a newer validation finished first.
  override async doValidation(uri: string): Validation {
    const request = this.validateDocument(uri)
    if (!this._languageSettings.orcaManifests?.[uri]) {
      return request
    }
    const group = this.manifests.get(uri) ?? { latest: request, pending: 0 }
    if (group.pending) {
      // One transient resolution failure would otherwise reject every overlapping validation.
      const latest: Validation = request.catch(() =>
        group.latest === latest ? this.validateDocument(uri) : group.latest
      )
      group.latest = latest
    }
    group.pending++
    this.manifests.set(uri, group)
    try {
      for (;;) {
        const latest = group.latest
        const diagnostics = await latest
        if (latest === group.latest) {
          return diagnostics
        }
      }
    } finally {
      if (--group.pending === 0) {
        this.manifests.delete(uri)
      }
    }
  }

  private async validateDocument(uri: string): Validation {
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
