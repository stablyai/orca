import { initialize } from 'monaco-editor/esm/vs/common/initialize.js'
import { blockedSchemaError, restrictJsonSchemaHosts } from './json-schema-host-boundary'
import { JsoncAwareJSONWorker } from './jsonc-aware-json-worker-class'
import { selectManifestSchema } from './json-manifest-schema'

const WORKER_SCHEMA_TIMEOUT_MS = 10_000
const MAX_PENDING_REQUESTS = 32
let nextRequestId = 0
const pending = new Map<
  number,
  {
    resolve: (response: Response) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  }
>()

// Proxy lazy schema fetches to the owning renderer so workspace ownership and network policy stay centralized.
globalThis.fetch = (input) => {
  const uri = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const blocked = blockedSchemaError(uri)
  if (blocked) {
    return Promise.reject(new Error(blocked))
  }
  if (pending.size >= MAX_PENDING_REQUESTS) {
    return Promise.reject(new Error('Too many concurrent JSON schema requests'))
  }
  const id = nextRequestId++
  return new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error('JSON schema request timed out'))
    }, WORKER_SCHEMA_TIMEOUT_MS)
    pending.set(id, { resolve, reject, timer })
    globalThis.postMessage({ orcaJsonSchema: 'request', id, uri })
  })
}

globalThis.addEventListener(
  'message',
  (event: MessageEvent) => {
    if (event.data?.orcaJsonSchema !== 'response') {
      return
    }
    event.stopImmediatePropagation()
    const request = pending.get(event.data.id)
    if (!request) {
      return
    }
    pending.delete(event.data.id)
    clearTimeout(request.timer)
    if (typeof event.data.content === 'string') {
      request.resolve(new Response(event.data.content))
    } else {
      request.reject(new Error(event.data.error || 'Unable to load JSON schema'))
    }
  },
  { capture: true }
)

// Same bootstrap as Monaco's json.worker entry, with JSONC severity handling and host-bound schema loading.
self.onmessage = () => {
  initialize((ctx, createData) => {
    const manifests = createData.languageSettings.orcaManifests
    restrictJsonSchemaHosts((uri, document) => selectManifestSchema(manifests?.[uri], document))
    return new JsoncAwareJSONWorker(ctx, createData)
  })
}
