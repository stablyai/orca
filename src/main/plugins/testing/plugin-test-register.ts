/** `node --import orca-test-register.mjs`: installs the plugin test hooks shipped beside it. */
import * as nodeModule from 'node:module'
import { MessageChannel, receiveMessageOnPort, workerData } from 'node:worker_threads'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import type { LoadPlan, LoadResult, ResolvePlan, ResolveResult } from './plugin-test-hooks'
import {
  type BuiltinFileOverride,
  cloneLoadContext,
  cloneResolveContext,
  deserializeError,
  errorCode,
  hasInlineSourceMap,
  isBinaryOrTextSource,
  isRecord,
  isSerializedError,
  normalizeDataUrlFormatError,
  origCaptureStackTrace,
  OrigError,
  origFileURLToPath,
  origReflectApply,
  parseStartupFlags,
  sourceMatchesMockedRead,
  withRestoredBuiltins,
  workerEnvWithoutNodeOptions
} from './plugin-test-register-flags'
import {
  isLoadPlan,
  isLoadResult,
  isResolvePlan,
  isResolveResult,
  isWorkerInitData,
  parseWorkerResponse,
  runHookWorker,
  WORKER_FLAG,
  type WorkerInitData,
  type WorkerRequest
} from './plugin-test-register-worker'

const WORKER_WAIT_TIMEOUT_MS = 30_000
const hooksUrl = new URL('./orca-test-hooks.mjs', import.meta.url).href
const registerIsDeprecated = Number(process.versions.node.split('.')[0]) >= 26

const DEFAULT_RESOLVE_MISS = new Set([
  'ERR_MODULE_NOT_FOUND',
  'ERR_UNSUPPORTED_DIR_IMPORT',
  'ERR_INVALID_FILE_URL_PATH',
  'ERR_INVALID_MODULE_SPECIFIER'
])
const setHas = Set.prototype.has
const isDefaultResolveMiss = (code: string): boolean =>
  Boolean(origReflectApply(setHas, DEFAULT_RESOLVE_MISS, [code]))

async function installIsolatedSyncHooks(): Promise<void> {
  const { hasExternalPreload, hasAsyncLoaderFlag, workerExecArgv } = parseStartupFlags(
    import.meta.url,
    import.meta.filename
  )
  let hasAsyncRegisterLoader = hasAsyncLoaderFlag
  const hasExternalLoader = (): boolean => hasExternalPreload || hasAsyncRegisterLoader

  // Track tests that call `module.register()` later so their loader can still intercept imports.
  const cjsModule: unknown = nodeModule.createRequire(import.meta.url)('node:module')
  if ((typeof cjsModule === 'object' || typeof cjsModule === 'function') && cjsModule !== null) {
    const originalRegister: unknown = Reflect.get(cjsModule, 'register')
    const syncExports: unknown = Reflect.get(cjsModule, 'syncBuiltinESMExports')
    if (typeof originalRegister === 'function') {
      Reflect.set(
        cjsModule,
        'register',
        function register(this: unknown, ...args: unknown[]): unknown {
          const result = origReflectApply(originalRegister, this, args)
          hasAsyncRegisterLoader = true
          return result
        }
      )
      if (typeof syncExports === 'function') {
        origReflectApply(syncExports, cjsModule, [])
      }
    }
  }

  // Snapshot every main-thread runtime primitive so test mocks + syncBuiltinESMExports() cannot reach hooks.
  const { load: aLoad, store: aStore, notify: aNotify, wait: aWait } = Atomics
  const receiveMessage = receiveMessageOnPort
  const workerErrors = new WeakSet<Error>()
  const weakSetAdd = WeakSet.prototype.add
  const weakSetHas = WeakSet.prototype.has
  const markWorkerError = (err: Error): void => {
    origReflectApply(weakSetAdd, workerErrors, [err])
  }
  const isWorkerError = (err: Error): boolean =>
    Boolean(origReflectApply(weakSetHas, workerErrors, [err]))

  const signal = new SharedArrayBuffer(16)
  const ctrl = new Int32Array(signal)
  const { port1, port2 } = new MessageChannel()
  const postToWorker = port1.postMessage.bind(port1)
  const worker = spawnWorkerThread(new URL(import.meta.url), {
    name: 'orca-plugin-transpile',
    workerData: { [WORKER_FLAG]: true, signal, dataPort: port2 } satisfies WorkerInitData,
    transferList: [port2],
    execArgv: workerExecArgv,
    env: workerEnvWithoutNodeOptions()
  })
  const terminateWorker = worker.terminate.bind(worker)

  let workerDead = false
  // Await startup asynchronously so any worker init error (e.g. bad execArgv) surfaces immediately
  // instead of blocking the event loop in `Atomics.wait` until timeout.
  await new Promise<void>((resolveReady, rejectReady) => {
    const cleanup = (): void => {
      worker.off('message', onMessage)
      worker.off('error', onError)
      worker.off('exit', onExit)
    }
    const onMessage = (msg: unknown): void => {
      cleanup()
      if (isRecord(msg) && msg.ready === true) {
        resolveReady()
      } else {
        workerDead = true
        void terminateWorker()
        const err =
          isRecord(msg) && isSerializedError(msg.error)
            ? msg.error
            : { message: 'Failed to initialize Orca test hooks' }
        rejectReady(deserializeError(err))
      }
    }
    const onError = (error: Error): void => {
      cleanup()
      workerDead = true
      rejectReady(error)
    }
    const onExit = (code: number): void => {
      cleanup()
      workerDead = true
      rejectReady(
        new OrigError(`Orca plugin test hook worker exited during startup (code ${code})`)
      )
    }
    worker.once('message', onMessage)
    worker.once('error', onError)
    worker.once('exit', onExit)
  })

  worker.once('exit', () => {
    workerDead = true
  })
  worker.unref()
  port1.unref()

  const waitForSignal = (index: number, label: string): number => {
    while (aLoad(ctrl, index) === 0) {
      const status = aWait(ctrl, index, 0, WORKER_WAIT_TIMEOUT_MS)
      if (status === 'timed-out') {
        workerDead = true
        void terminateWorker()
        throw new OrigError(`Orca plugin test hook worker timed out during ${label}`)
      }
    }
    return aLoad(ctrl, index)
  }

  function rpcRaw(req: WorkerRequest): unknown {
    if (workerDead) {
      throw new OrigError('Orca plugin test hook worker is no longer running')
    }
    postToWorker(req)
    aStore(ctrl, 1, 1)
    aNotify(ctrl, 1)
    const state = waitForSignal(2, req.type)
    aStore(ctrl, 2, 0)
    if (state < 0) {
      workerDead = true
      throw new OrigError(`Orca plugin test hook worker exited unexpectedly during ${req.type}`)
    }
    const resp = parseWorkerResponse(receiveMessage(port1)?.message)
    if (!resp) {
      workerDead = true
      throw new OrigError(`Orca plugin test hook worker returned no response for ${req.type}`)
    }
    if (!resp.ok) {
      const error = deserializeError(resp.error)
      markWorkerError(error)
      throw error
    }
    return resp.result
  }

  function rpcResolve(req: Extract<WorkerRequest, { type: 'resolve' }>): ResolveResult {
    const result = rpcRaw(req)
    if (!isResolveResult(result)) {
      throw new OrigError('Invalid resolve result from Orca plugin test hook worker')
    }
    return result
  }

  function rpcLoad(req: Extract<WorkerRequest, { type: 'load' }>): LoadResult {
    const result = rpcRaw(req)
    if (!isLoadResult(result)) {
      throw new OrigError('Invalid load result from Orca plugin test hook worker')
    }
    return result
  }

  function rpcPlanResolve(req: Extract<WorkerRequest, { type: 'planResolve' }>): ResolvePlan {
    const result = rpcRaw(req)
    if (!isResolvePlan(result)) {
      throw new OrigError('Invalid resolve plan from Orca plugin test hook worker')
    }
    return result
  }

  function rpcPlanLoad(req: Extract<WorkerRequest, { type: 'planLoad' }>): LoadPlan {
    const result = rpcRaw(req)
    if (!isLoadPlan(result)) {
      throw new OrigError('Invalid load plan from Orca plugin test hook worker')
    }
    return result
  }

  function rpcTranspile(req: Extract<WorkerRequest, { type: 'transpileLoad' }>): string {
    const result = rpcRaw(req)
    if (typeof result !== 'string') {
      throw new OrigError('Invalid transpile result from Orca plugin test hook worker')
    }
    return result
  }

  function rpcBoolean(
    req: Extract<WorkerRequest, { type: 'matchesDefaultResolve' | 'isDelegatedOverride' }>
  ): boolean {
    return rpcRaw(req) === true
  }

  function rpcRecoverWorker(
    req: Extract<WorkerRequest, { type: 'recoverWorkerImport' }>
  ): string | null {
    const result = rpcRaw(req)
    return typeof result === 'string' ? result : null
  }

  const callNext = <T>(
    fn: () => T,
    fileOverride?: BuiltinFileOverride
  ): { value: T; hadUnrestorableMock: boolean; fileOverrideHit: boolean } =>
    hasExternalPreload && !hasAsyncRegisterLoader
      ? withRestoredBuiltins(fn, fileOverride)
      : { value: fn(), hadUnrestorableMock: false, fileOverrideHit: false }

  const resolveHook: NonNullable<Parameters<typeof nodeModule.registerHooks>[0]['resolve']> = (
    specifier,
    context,
    nextResolve
  ) => {
    // Why `importAttributes`: Node sets it on ESM imports and omits it on CJS `require()`.
    if (context.importAttributes === undefined) {
      return nextResolve(specifier, context)
    }
    try {
      const ctx = cloneResolveContext(context)
      if (!hasExternalLoader()) {
        return rpcResolve({ type: 'resolve', specifier, context: ctx })
      }
      const plan = rpcPlanResolve({ type: 'planResolve', specifier, context: ctx })
      if (plan.kind === 'passthrough') {
        return callNext(() => nextResolve(specifier, context)).value
      }
      if (plan.kind === 'worker') {
        try {
          const result = callNext(() => nextResolve(specifier, context)).value
          rpcRaw({ type: 'trackWorkerModule', url: result.url })
          return result
        } catch (error) {
          const recovered = rpcRecoverWorker({
            type: 'recoverWorkerImport',
            specifier,
            parentURL: context.parentURL
          })
          if (recovered) {
            return { url: recovered, shortCircuit: true }
          }
          throw error
        }
      }
      if (plan.kind === 'orca' || plan.kind === 'worker-refuse' || plan.kind === 'refuse') {
        try {
          const delegated = callNext(() => nextResolve(specifier, context)).value
          if (
            !rpcBoolean({
              type: 'matchesDefaultResolve',
              specifier,
              context: ctx,
              url: delegated.url
            })
          ) {
            return delegated
          }
        } catch (error) {
          if (!isDefaultResolveMiss(errorCode(error) ?? '')) {
            throw error
          }
        }
        if (plan.kind === 'orca') {
          return { url: plan.url, shortCircuit: true }
        }
        throw new OrigError(plan.message)
      }
      try {
        const delegated = callNext(() => nextResolve(specifier, context)).value
        if (
          rpcBoolean({
            type: 'isDelegatedOverride',
            specifier,
            context: ctx,
            delegatedUrl: delegated.url,
            orcaUrl: plan.url
          })
        ) {
          return delegated
        }
      } catch (error) {
        if (!isDefaultResolveMiss(errorCode(error) ?? '')) {
          throw error
        }
      }
      return plan.format
        ? { url: plan.url, format: plan.format, shortCircuit: true }
        : { url: plan.url, shortCircuit: true }
    } catch (error) {
      if (error instanceof OrigError && !isWorkerError(error)) {
        origCaptureStackTrace(error, resolveHook)
      }
      throw error
    }
  }

  const loadHook: NonNullable<Parameters<typeof nodeModule.registerHooks>[0]['load']> = (
    url,
    context,
    nextLoad
  ) => {
    if (context.importAttributes === undefined) {
      return nextLoad(url, context)
    }
    try {
      const ctx = cloneLoadContext(context)
      if (!hasExternalLoader()) {
        return rpcLoad({ type: 'load', url, context: ctx })
      }
      const plan = rpcPlanLoad({ type: 'planLoad', url })
      if (plan.kind === 'passthrough') {
        try {
          const { value: loaded, hadUnrestorableMock } = callNext(() => nextLoad(url, context))
          const loadedSource = isBinaryOrTextSource(loaded.source) ? loaded.source : undefined
          if (hadUnrestorableMock && sourceMatchesMockedRead(url, loadedSource)) {
            return rpcLoad({ type: 'load', url, context: ctx })
          }
          return loaded
        } catch (error) {
          throw normalizeDataUrlFormatError(url, error)
        }
      }
      if (hasExternalPreload && !hasAsyncRegisterLoader) {
        // Transpile with Orca first so preloaded loaders (e.g. `tsx` or a sync transform hook)
        // receive Orca's JS output as they do when Orca runs via `module.register()`.
        let transpiled: string | undefined
        try {
          transpiled = rpcTranspile({
            type: 'transpileLoad',
            kind: plan.kind,
            path: plan.path,
            url
          })
        } catch (error) {
          if (errorCode(error) !== 'ENOENT') {
            throw error
          }
        }
        if (transpiled !== undefined) {
          try {
            const fileOverride: BuiltinFileOverride = {
              url,
              path: origFileURLToPath(url),
              source: transpiled
            }
            const {
              value: loaded,
              hadUnrestorableMock,
              fileOverrideHit
            } = callNext(() => nextLoad(url, { ...context, format: 'module' }), fileOverride)
            if (hadUnrestorableMock || loaded.format === 'commonjs') {
              return { format: 'module', source: transpiled, shortCircuit: true }
            }
            if (
              loaded.format !== 'module' &&
              loaded.format !== 'module-typescript' &&
              loaded.format !== 'commonjs-typescript'
            ) {
              return { ...loaded, shortCircuit: true }
            }
            if (fileOverrideHit) {
              return { ...loaded, shortCircuit: true }
            }
            // On Node 26.0.x, defaultLoadSync bypasses live `fs.readFileSync`: if a preloaded
            // transpiler (like `tsx`) already compiled raw source with a source map, keep Orca's
            // transpiled output; otherwise transpile any text hook edits via Orca.
            const loadedSource = isBinaryOrTextSource(loaded.source) ? loaded.source : undefined
            if (loadedSource === undefined || hasInlineSourceMap(loadedSource)) {
              return { format: 'module', source: transpiled, shortCircuit: true }
            }
            const finalSource = rpcTranspile({
              type: 'transpileLoad',
              kind: plan.kind,
              path: plan.path,
              url,
              source: loadedSource
            })
            return { format: 'module', source: finalSource, shortCircuit: true }
          } catch (error) {
            if (errorCode(error) !== 'ERR_UNKNOWN_FILE_EXTENSION') {
              throw error
            }
            return { format: 'module', source: transpiled, shortCircuit: true }
          }
        }
      }
      let source: string | ArrayBuffer | Uint8Array | undefined
      try {
        const { value: loaded, hadUnrestorableMock } = callNext(() =>
          nextLoad(url, { ...context, format: 'module' })
        )
        const loadedSource = isBinaryOrTextSource(loaded.source) ? loaded.source : undefined
        if (loaded.format === 'commonjs') {
          // Plugin sources are always ESM; ignore CommonJS output from a downstream loader.
        } else if (
          loaded.format !== 'module' &&
          loaded.format !== 'module-typescript' &&
          loaded.format !== 'commonjs-typescript'
        ) {
          return loaded
        } else if (
          loadedSource !== undefined &&
          (!hadUnrestorableMock || !sourceMatchesMockedRead(url, loadedSource))
        ) {
          source = loadedSource
        }
      } catch (error) {
        if (errorCode(error) !== 'ERR_UNKNOWN_FILE_EXTENSION') {
          throw error
        }
      }
      const transpiled = rpcTranspile({
        type: 'transpileLoad',
        kind: plan.kind,
        path: plan.path,
        url,
        source
      })
      return { format: 'module', source: transpiled, shortCircuit: true }
    } catch (error) {
      if (error instanceof OrigError && !isWorkerError(error)) {
        origCaptureStackTrace(error, loadHook)
      }
      throw error
    }
  }

  nodeModule.registerHooks({ resolve: resolveHook, load: loadHook })
}

if (isWorkerInitData(workerData)) {
  await runHookWorker(workerData, hooksUrl)
} else if (registerIsDeprecated) {
  await installIsolatedSyncHooks()
} else {
  nodeModule.register(hooksUrl)
}
