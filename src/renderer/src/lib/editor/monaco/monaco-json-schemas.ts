import type * as Monaco from 'monaco-editor'
import { useAppStore } from '@/store'
import { createJsonSchemaCache, fetchJsonSchema } from './json-schema-cache'
import {
  manifestSchemaName,
  matchCatalogSchemaUrl,
  parseJsonSchemaCatalog,
  toJsonSchemaFileMatch,
  type JsonSchemaCatalog
} from './json-schema-catalog'
import { readJsonSchemaFile } from './json-schema-file-reader'

export {
  matchCatalogSchemaUrl,
  matchesSchemaStorePattern,
  parseJsonSchemaCatalog,
  toJsonSchemaFileMatch
} from './json-schema-catalog'

const CATALOG_URI = 'https://www.schemastore.org/api/json/catalog.json'
const LOCAL_SCHEMA_RESET_DEBOUNCE_MS = 400
const MANIFEST_PATH = /(?:^|[/\\])manifest\.json$/i
const MAX_MANIFEST_CHARS = 256 * 1024

function readManifestName(model: Monaco.editor.ITextModel, previous?: string): string | undefined {
  return model.getValueLength() <= MAX_MANIFEST_CHARS
    ? manifestSchemaName(model.getValue(), previous)
    : undefined
}

function downloadsEnabled(
  settings: { editorRemoteJsonSchemas?: boolean } | null | undefined
): boolean {
  return settings != null && settings.editorRemoteJsonSchemas !== false
}

const remoteEnabled = (): boolean => downloadsEnabled(useAppStore.getState().settings)
const schemaCache = createJsonSchemaCache(
  (uri, signal) => (/^https?:/i.test(uri) ? fetchJsonSchema(uri, signal) : readJsonSchemaFile(uri)),
  remoteEnabled
)

export function connectJsonSchemaWorker(worker: Worker): Worker {
  worker.addEventListener('message', (event: MessageEvent) => {
    if (event.data?.orcaJsonSchema !== 'request') {
      return
    }
    event.stopImmediatePropagation()
    const { id, uri } = event.data
    if (typeof id !== 'number' || typeof uri !== 'string') {
      return
    }
    void schemaCache.read(uri).then(
      (content) => worker.postMessage({ orcaJsonSchema: 'response', id, content }),
      (error: unknown) =>
        worker.postMessage({
          orcaJsonSchema: 'response',
          id,
          error: error instanceof Error ? error.message : 'Unable to load JSON schema'
        })
    )
  })
  return worker
}

function isWorkspaceJsonModel(model: Monaco.editor.ITextModel): boolean {
  if (model.getLanguageId() !== 'json') {
    return false
  }
  const scheme = model.uri.scheme.toLowerCase()
  return scheme === 'file' || scheme === 'vscode-remote'
}

export function installMonacoJsonSchemas(monaco: typeof Monaco): () => void {
  let catalog: JsonSchemaCatalog | undefined
  let catalogRequest: Promise<void> | undefined
  let disposed = false
  let lastConfiguration = ''
  let lastOptions: Monaco.json.DiagnosticsOptions | undefined
  const manifestNames = new Map<Monaco.editor.ITextModel, string | undefined>()
  // Retain closed tabs without binding a reopened manifest to two schemas.
  const urlByMatch = new Map<string, string>()
  const contentSubs = new Map<
    string,
    { dispose: () => void; timer: ReturnType<typeof setTimeout> | null }
  >()

  const buildSchemasOption = (): { uri: string; fileMatch: string[] }[] => {
    const grouped = new Map<string, string[]>()
    for (const [match, url] of urlByMatch) {
      const matches = grouped.get(url)
      if (matches) {
        matches.push(match)
      } else {
        grouped.set(url, [match])
      }
    }
    return Array.from(grouped, ([uri, fileMatch]) => ({ uri, fileMatch }))
  }

  const configure = (edited?: Monaco.editor.ITextModel): void => {
    if (disposed) {
      return
    }
    const jsonModels = edited ? [edited] : monaco.editor.getModels().filter(isWorkspaceJsonModel)
    const remoteOn = remoteEnabled()
    if (!remoteOn) {
      urlByMatch.clear()
    } else if (catalog) {
      for (const model of jsonModels) {
        if (MANIFEST_PATH.test(model.uri.path) && !manifestNames.has(model)) {
          manifestNames.set(model, readManifestName(model))
        }
        const url = matchCatalogSchemaUrl(catalog, model.uri.path, manifestNames.get(model))
        if (url) {
          urlByMatch.set(toJsonSchemaFileMatch(model.uri), url)
        } else if (manifestNames.has(model)) {
          urlByMatch.delete(toJsonSchemaFileMatch(model.uri))
        }
      }
    }
    // Keep strict JSON defaults here; JsoncAwareJSONWorker relaxes comments/trailing commas for JSONC config files.
    const options: Monaco.json.DiagnosticsOptions = {
      validate: true,
      allowComments: false,
      trailingCommas: 'error',
      enableSchemaRequest: true,
      schemaValidation: 'error',
      schemas: remoteOn ? buildSchemasOption() : []
    }
    const configuration = JSON.stringify([remoteOn, options])
    if (configuration !== lastConfiguration) {
      lastConfiguration = configuration
      lastOptions = options
      monaco.json.jsonDefaults.setDiagnosticsOptions(options)
    }
    if (jsonModels.length > 0 && remoteOn && !catalog && !catalogRequest) {
      catalogRequest = schemaCache
        .read(CATALOG_URI)
        .then((text) => {
          catalog = parseJsonSchemaCatalog(text)
          configure()
        })
        .catch(() => {
          catalogRequest = undefined
          // Explicit $schema still works when the optional filename catalog is unavailable.
        })
    }
  }

  const watchSchemaModelEdits = (model: Monaco.editor.ITextModel): void => {
    const key = model.uri.toString()
    if (contentSubs.has(key) || !isWorkspaceJsonModel(model)) {
      return
    }
    const entry: { dispose: () => void; timer: ReturnType<typeof setTimeout> | null } = {
      timer: null,
      dispose: () => {}
    }
    const sub = model.onDidChangeContent(() => {
      if (entry.timer) {
        clearTimeout(entry.timer)
      }
      entry.timer = setTimeout(() => {
        entry.timer = null
        if (disposed || model.isDisposed()) {
          return
        }
        if (manifestNames.has(model)) {
          const previous = manifestNames.get(model)
          const next = readManifestName(model, previous)
          if (next !== previous) {
            manifestNames.set(model, next)
            configure(model)
          }
        }
        void monaco.json
          .getWorker()
          .then((getWorker) => getWorker(model.uri))
          .then((worker) => {
            // Monaco's worker proxy implements `get` without `has`, so avoid `in` checks.
            const resetSchema: unknown = Reflect.get(worker, 'resetSchema')
            if (typeof resetSchema !== 'function') {
              return false
            }
            return resetSchema.call(worker, model.uri.toString())
          })
          .then((invalidated) => {
            if (invalidated && !disposed && lastOptions) {
              // Trigger DiagnosticsAdapter to revalidate dependent open JSON models against the updated schema.
              monaco.json.jsonDefaults.setDiagnosticsOptions({ ...lastOptions })
            }
          })
          .catch(() => {})
      }, LOCAL_SCHEMA_RESET_DEBOUNCE_MS)
    })
    entry.dispose = () => {
      if (entry.timer) {
        clearTimeout(entry.timer)
      }
      sub.dispose()
    }
    contentSubs.set(key, entry)
  }

  const unwatchSchemaModelEdits = (model: Monaco.editor.ITextModel): void => {
    const key = model.uri.toString()
    const entry = contentSubs.get(key)
    if (entry) {
      entry.dispose()
      contentSubs.delete(key)
      manifestNames.delete(model)
    }
  }

  for (const model of monaco.editor.getModels()) {
    watchSchemaModelEdits(model)
  }

  const created = monaco.editor.onDidCreateModel((model) => {
    if (model.getLanguageId() === 'json') {
      watchSchemaModelEdits(model)
      configure()
    }
  })
  const changedLanguage = monaco.editor.onDidChangeModelLanguage((event) => {
    if (event.model.getLanguageId() === 'json') {
      watchSchemaModelEdits(event.model)
      configure()
    } else if (event.oldLanguage === 'json') {
      unwatchSchemaModelEdits(event.model)
    }
  })
  const willDispose = monaco.editor.onWillDisposeModel(unwatchSchemaModelEdits)
  const unsubscribe = useAppStore.subscribe((state, previous) => {
    if (downloadsEnabled(state.settings) === downloadsEnabled(previous.settings)) {
      return
    }
    schemaCache.clear()
    urlByMatch.clear()
    manifestNames.clear()
    configure()
  })
  configure()
  return () => {
    disposed = true
    created.dispose()
    changedLanguage.dispose()
    willDispose.dispose()
    unsubscribe()
    for (const entry of contentSubs.values()) {
      entry.dispose()
    }
    manifestNames.clear()
    contentSubs.clear()
    urlByMatch.clear()
    schemaCache.clear()
  }
}
