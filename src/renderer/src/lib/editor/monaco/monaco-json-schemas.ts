import type * as Monaco from 'monaco-editor'
import { useAppStore } from '@/store'
import { createJsonSchemaCache, fetchJsonSchema } from './json-schema-cache'
import {
  matchCatalogSchemaUrl,
  parseJsonSchemaCatalog,
  toJsonSchemaFileMatch,
  type JsonSchemaCatalog
} from './json-schema-catalog'
import { manifestSchemas, type ManifestSchemas } from './json-manifest-schema'
import { readJsonSchemaFile } from './json-schema-file-reader'

export {
  matchCatalogSchemaUrl,
  matchesSchemaStorePattern,
  parseJsonSchemaCatalog,
  toJsonSchemaFileMatch
} from './json-schema-catalog'

const CATALOG_URI = 'https://www.schemastore.org/api/json/catalog.json'
const LOCAL_SCHEMA_RESET_DEBOUNCE_MS = 400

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
  // Accumulate matched `{ url -> Set<fileMatch> }` so closing a JSON tab never restarts the worker.
  const manifests = new Map<string, ManifestSchemas>()
  const matchedByUrl = new Map<string, Set<string>>()
  const contentSubs = new Map<
    string,
    { dispose: () => void; timer: ReturnType<typeof setTimeout> | null }
  >()

  const buildSchemasOption = (): { uri: string; fileMatch: string[] }[] => {
    const out: { uri: string; fileMatch: string[] }[] = []
    for (const [uri, matches] of matchedByUrl) {
      out.push({ uri, fileMatch: [...matches] })
    }
    return out
  }

  const configure = (): void => {
    if (disposed) {
      return
    }
    const jsonModels = monaco.editor.getModels().filter(isWorkspaceJsonModel)
    const remoteOn = remoteEnabled()
    if (!remoteOn) {
      matchedByUrl.clear()
      manifests.clear()
    } else if (catalog) {
      for (const model of jsonModels) {
        if (/(?:^|[/\\])manifest\.json$/i.test(model.uri.path)) {
          const uri = model.uri.toString()
          if (!manifests.has(uri)) {
            manifests.set(uri, manifestSchemas(catalog, model.uri.path))
          }
          continue
        }
        const url = matchCatalogSchemaUrl(catalog, model.uri.path)
        if (!url) {
          continue
        }
        let set = matchedByUrl.get(url)
        if (!set) {
          set = new Set<string>()
          matchedByUrl.set(url, set)
        }
        set.add(toJsonSchemaFileMatch(model.uri))
      }
    }
    // Keep strict JSON defaults here; JsoncAwareJSONWorker relaxes comments/trailing commas for JSONC config files.
    const options: Monaco.json.DiagnosticsOptions = {
      validate: true,
      allowComments: false,
      trailingCommas: 'error',
      enableSchemaRequest: true,
      schemaValidation: 'error',
      schemas: remoteOn ? buildSchemasOption() : [],
      ...(manifests.size ? { topoManifests: Object.fromEntries(manifests) } : {})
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
    matchedByUrl.clear()
    manifests.clear()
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
    contentSubs.clear()
    matchedByUrl.clear()
    manifests.clear()
    schemaCache.clear()
  }
}
