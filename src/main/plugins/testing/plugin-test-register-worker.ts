import * as nodeModule from 'node:module'
import { MessagePort, parentPort, receiveMessageOnPort } from 'node:worker_threads'
import type * as TestHooksModule from './plugin-test-hooks'
import type {
  LoadPlan,
  LoadResult,
  ResolveContext,
  ResolvePlan,
  ResolveResult
} from './plugin-test-hooks'
import {
  cloneImportAttributes,
  isRecord,
  isSerializedError,
  type LoadContext,
  normalizeDataUrlFormatError,
  type SerializedError,
  serializeError
} from './plugin-test-register-flags'

export const WORKER_FLAG = '__orcaPluginTestHookWorker'
const BOOTSTRAP_SPECIFIER = 'orca-internal:bootstrap'

export type WorkerInitData = {
  [WORKER_FLAG]: true
  signal: SharedArrayBuffer
  dataPort: MessagePort
}
export type WorkerRequest =
  | { type: 'resolve'; specifier: string; context: ResolveContext }
  | { type: 'load'; url: string; context: LoadContext }
  | { type: 'planResolve'; specifier: string; context: ResolveContext }
  | { type: 'matchesDefaultResolve'; specifier: string; context: ResolveContext; url: string }
  | {
      type: 'isDelegatedOverride'
      specifier: string
      context: ResolveContext
      delegatedUrl: string
      orcaUrl: string
    }
  | { type: 'trackWorkerModule'; url: string }
  | { type: 'recoverWorkerImport'; specifier: string; parentURL?: string }
  | { type: 'planLoad'; url: string }
  | {
      type: 'transpileLoad'
      kind: 'worker' | 'frame'
      path: string
      url: string
      source?: string | ArrayBuffer | Uint8Array
    }

type NextResolveSync = Parameters<
  NonNullable<Parameters<typeof nodeModule.registerHooks>[0]['resolve']>
>[2]
type NextLoadSync = Parameters<
  NonNullable<Parameters<typeof nodeModule.registerHooks>[0]['load']>
>[2]
type SyncResolve = (specifier: string, context: ResolveContext) => ResolveResult
type SyncLoad = (url: string, context: unknown) => LoadResult
type HooksModule = typeof TestHooksModule

export function isWorkerInitData(value: unknown): value is WorkerInitData {
  return (
    isRecord(value) &&
    value[WORKER_FLAG] === true &&
    value.signal instanceof SharedArrayBuffer &&
    value.dataPort instanceof MessagePort
  )
}

export function isResolveResult(value: unknown): value is ResolveResult {
  return isRecord(value) && typeof value.url === 'string'
}

export function isLoadResult(value: unknown): value is LoadResult {
  return isRecord(value) && (typeof value.format === 'string' || value.format === null)
}

export function isResolvePlan(value: unknown): value is ResolvePlan {
  if (!isRecord(value) || typeof value.kind !== 'string') {
    return false
  }
  switch (value.kind) {
    case 'orca':
    case 'rewrite':
      return typeof value.url === 'string'
    case 'refuse':
    case 'worker-refuse':
      return typeof value.message === 'string'
    case 'worker':
    case 'passthrough':
      return true
    default:
      return false
  }
}

export function isLoadPlan(value: unknown): value is LoadPlan {
  if (!isRecord(value) || typeof value.kind !== 'string') {
    return false
  }
  if (value.kind === 'passthrough') {
    return true
  }
  return (value.kind === 'worker' || value.kind === 'frame') && typeof value.path === 'string'
}

export function parseWorkerResponse(
  raw: unknown
): { ok: true; result: unknown } | { ok: false; error: SerializedError } | undefined {
  if (!isRecord(raw) || typeof raw.ok !== 'boolean') {
    return undefined
  }
  if (raw.ok) {
    return { ok: true, result: raw.result }
  }
  return {
    ok: false,
    error: isSerializedError(raw.error) ? raw.error : { message: 'Unknown worker error' }
  }
}

function isHooksModule(value: unknown): value is HooksModule {
  return (
    isRecord(value) &&
    typeof value.resolve === 'function' &&
    typeof value.load === 'function' &&
    typeof value.planResolve === 'function' &&
    typeof value.planLoad === 'function' &&
    typeof value.sameDiskFile === 'function' &&
    typeof value.trackWorkerModule === 'function' &&
    typeof value.recoverWorkerImport === 'function' &&
    typeof value.transpilePluginLoad === 'function'
  )
}

function isWorkerRequest(value: unknown): value is WorkerRequest {
  if (!isRecord(value) || typeof value.type !== 'string') {
    return false
  }
  switch (value.type) {
    case 'resolve':
    case 'load':
    case 'planResolve':
    case 'matchesDefaultResolve':
    case 'isDelegatedOverride':
    case 'trackWorkerModule':
    case 'recoverWorkerImport':
    case 'planLoad':
    case 'transpileLoad':
      return true
    default:
      return false
  }
}

function toLoadContext(value: unknown): LoadContext {
  if (!isRecord(value)) {
    return {}
  }
  const out: LoadContext = {}
  if (typeof value.format === 'string' || value.format === null) {
    out.format = value.format
  }
  if (Array.isArray(value.conditions)) {
    out.conditions = value.conditions.filter((c): c is string => typeof c === 'string')
  }
  if (isRecord(value.importAttributes)) {
    const attrs: Record<string, string> = {}
    for (const [k, v] of Object.entries(value.importAttributes)) {
      if (typeof v === 'string') {
        attrs[k] = v
      }
    }
    out.importAttributes = attrs
  }
  return out
}

function defaultResolveMatches(
  defaultResolve: SyncResolve,
  hooks: HooksModule,
  specifier: string,
  context: ResolveContext,
  url: string
): boolean {
  try {
    return hooks.sameDiskFile(defaultResolve(specifier, context).url, url)
  } catch {
    return false
  }
}

function handleWorkerRequest(
  req: WorkerRequest,
  hooks: HooksModule,
  defaultResolve: SyncResolve,
  defaultLoad: SyncLoad
): unknown {
  switch (req.type) {
    case 'resolve': {
      const r = hooks.resolve(req.specifier, req.context, defaultResolve)
      if (r instanceof Promise) {
        throw new Error('Unexpected async resolve hook result in worker')
      }
      return {
        url: r.url,
        shortCircuit: true,
        ...(r.format !== undefined ? { format: r.format } : {}),
        ...(r.importAttributes !== undefined ? { importAttributes: { ...r.importAttributes } } : {})
      }
    }
    case 'load': {
      let r: LoadResult
      try {
        const loaded = hooks.load(req.url, req.context, defaultLoad)
        if (loaded instanceof Promise) {
          throw new Error('Unexpected async load hook result in worker')
        }
        r = loaded
      } catch (error) {
        throw normalizeDataUrlFormatError(req.url, error)
      }
      // Why omit `source` for `commonjs`/`builtin`: returning `source` pushes CJS through
      // Node's synthetic-source CJS path instead of `Module._load`, breaking require() and cache.
      const includeSource =
        r.source !== undefined && r.format !== 'commonjs' && r.format !== 'builtin'
      return {
        format: r.format,
        shortCircuit: true,
        ...(includeSource ? { source: r.source } : {})
      }
    }
    case 'planResolve':
      return hooks.planResolve(req.specifier, req.context)
    case 'matchesDefaultResolve':
      return defaultResolveMatches(defaultResolve, hooks, req.specifier, req.context, req.url)
    case 'isDelegatedOverride':
      return (
        !hooks.sameDiskFile(req.delegatedUrl, req.orcaUrl) &&
        !defaultResolveMatches(defaultResolve, hooks, req.specifier, req.context, req.delegatedUrl)
      )
    case 'trackWorkerModule':
      hooks.trackWorkerModule(req.url)
      return null
    case 'recoverWorkerImport':
      return hooks.recoverWorkerImport(req.specifier, req.parentURL)
    case 'planLoad':
      return hooks.planLoad(req.url)
    case 'transpileLoad':
      return hooks.transpilePluginLoad(req.kind, req.path, req.url, req.source)
  }
}

export async function runHookWorker(data: WorkerInitData, hooksUrl: string): Promise<void> {
  const ctrl = new Int32Array(data.signal)
  const port = data.dataPort
  process.on('exit', () => {
    if (Atomics.load(ctrl, 2) === 0) {
      Atomics.store(ctrl, 2, -1)
      Atomics.notify(ctrl, 2)
    }
  })
  try {
    let rawDefaultResolve: NextResolveSync | undefined
    let rawDefaultLoad: NextLoadSync | undefined
    const bootstrap = nodeModule.registerHooks({
      resolve(specifier, context, nextResolve) {
        if (!rawDefaultResolve) {
          rawDefaultResolve = nextResolve
        }
        if (specifier === BOOTSTRAP_SPECIFIER) {
          return { url: 'data:text/javascript,', shortCircuit: true }
        }
        return nextResolve(specifier, context)
      },
      load(url, context, nextLoad) {
        if (!rawDefaultLoad) {
          rawDefaultLoad = nextLoad
        }
        return nextLoad(url, context)
      }
    })
    await import(BOOTSTRAP_SPECIFIER)
    bootstrap.deregister()
    const capturedResolve = rawDefaultResolve
    const capturedLoad = rawDefaultLoad
    if (!capturedResolve || !capturedLoad) {
      throw new Error('Failed to capture Node default module hooks in worker')
    }
    // Why pass every key explicitly: Node's `nextStep` reuses `mergedContext` via `Object.assign`,
    // so omitted keys would inherit stale values (`format`, `parentURL`, etc.) from prior calls.
    const defaultResolve: SyncResolve = (specifier, context) => {
      const res = capturedResolve(specifier, {
        parentURL: context.parentURL,
        conditions: context.conditions,
        importAttributes: context.importAttributes ?? {}
      })
      return {
        url: res.url,
        shortCircuit: res.shortCircuit,
        format: res.format,
        importAttributes: cloneImportAttributes(res.importAttributes)
      }
    }
    const defaultLoad: SyncLoad = (url, context) => {
      const ctx = toLoadContext(context)
      const res = capturedLoad(url, {
        format: ctx.format ?? undefined,
        conditions: ctx.conditions,
        importAttributes: ctx.importAttributes ?? {}
      })
      const source =
        typeof res.source === 'string' ||
        res.source instanceof ArrayBuffer ||
        res.source instanceof Uint8Array
          ? res.source
          : res.source && ArrayBuffer.isView(res.source)
            ? new Uint8Array(res.source.buffer, res.source.byteOffset, res.source.byteLength)
            : undefined
      return {
        format: res.format ?? null,
        source,
        shortCircuit: res.shortCircuit
      }
    }
    const imported: unknown = await import(hooksUrl)
    if (!isHooksModule(imported)) {
      throw new Error('Invalid Orca plugin test hooks module')
    }
    parentPort?.postMessage({ ready: true })
    while (true) {
      Atomics.wait(ctrl, 1, 0)
      Atomics.store(ctrl, 1, 0)
      const rawMsg: unknown = receiveMessageOnPort(port)?.message
      if (!isWorkerRequest(rawMsg)) {
        continue
      }
      try {
        port.postMessage({
          ok: true,
          result: handleWorkerRequest(rawMsg, imported, defaultResolve, defaultLoad)
        })
      } catch (error) {
        port.postMessage({ ok: false, error: serializeError(error) })
      }
      Atomics.store(ctrl, 2, 1)
      Atomics.notify(ctrl, 2)
    }
  } catch (error) {
    parentPort?.postMessage({ ready: false, error: serializeError(error) })
  }
}
