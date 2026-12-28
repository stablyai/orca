import { JSONWorker } from 'monaco-editor/esm/vs/language/json/jsonWorker.js'
import { decodeURIComponentOrOriginal } from '../../../../../shared/text/lenient-uri-decoding'

// VS Code's JSONC files, plus Avro schemas, whose tools accept comments; bare settings.json/keybindings.json stay strict because Claude Code and Orca parse them as plain JSON.
const JSONC_MODEL_PATH =
  /(?:\.(?:jsonc|code-workspace|swcrc|avsc)|(?:^|[/\\])(?:[jt]sconfig(?:[.-][^/\\]*)?\.json|\.vscode[/\\][^/\\]+\.json|\.?devcontainer\.json|\.eslintrc(?:\.json)?|\.babelrc(?:\.json)?|babel\.config\.json|\.jshintrc|typedoc\.json))$/i
const DIFF_MODEL_URI = /^(?:diff|diff-section):/i

// Editor and diff tab ids lead with the worktree id, whose root may itself end in `.jsonc`; other keys (absolute file paths) count whole.
function diffTabKeyPathPieces(key: string): string[] {
  const fileId = key.replace(/^external-change-compare:/, '')
  if (/^editor(?:-diff)?:/.test(fileId)) {
    // `editor:<worktree>:<runtime>:<path>` and `editor-diff:<worktree>:<runtime>:<source>:<path>`, each piece URI-encoded.
    return fileId.split(':').slice(2).map(decodeURIComponentOrOriginal)
  }
  const diffMarker = fileId.indexOf('::diff::')
  if (diffMarker === -1) {
    return fileId.split(':')
  }
  // `<worktree>::diff::<source>::<path>`; a branch diff's source also names its base ref, which can end like a file name.
  return fileId
    .slice(diffMarker)
    .replace(/^::diff::branch::.*?::/, '')
    .split(':')
}

function isJsoncModel(uri: string): boolean {
  if (!DIFF_MODEL_URI.test(uri)) {
    return JSONC_MODEL_PATH.test(decodeURIComponentOrOriginal(uri))
  }
  const pieces = decodeURIComponentOrOriginal(uri).split(':')
  if (uri.startsWith('diff-section:')) {
    // `diff-section:<worktree>:<scope>:<area>:<path>:<generation>:<side>`; Monaco unescapes their colons, so read the path from the end.
    return JSONC_MODEL_PATH.test(pieces.at(-3) ?? '')
  }
  // `diff:<side>:<owner key>:<model key>`, with each key's `%` escapes written as `~`.
  return pieces
    .slice(2)
    .some((piece) =>
      diffTabKeyPathPieces(
        decodeURIComponentOrOriginal(piece.replace(/~([0-9a-fA-F]{2})/g, '%$1'))
      ).some((part) => JSONC_MODEL_PATH.test(part))
    )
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
    const isJsonc = isJsoncModel(uri)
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
