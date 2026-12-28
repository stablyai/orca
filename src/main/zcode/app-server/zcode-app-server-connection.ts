import { spawnProcess } from '@orca/process-host'
import { spawnManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { awaitProviderChildSpawn } from '../../provider-process/provider-child'
import type { ProviderProcessSpawner } from '../../provider-process/provider-process-spawn'
import { createProviderRecordReader } from '../../provider-process/provider-record-reader'
import { afterProviderOutputDrains } from '../../provider-process/provider-exit-output-drain'
import { withProviderRequestTimeout } from '../../provider-process/provider-request-timeout'
import { withLostProviderOutcome } from '../../provider-process/provider-process-exit-status'
import type { ProviderProcessCloseOptions } from '../../provider-process/provider-process-close'
import { ProviderStdioWriteQueue } from '../../provider-process/provider-stdio-write-queue'
import {
  ZcodeAppServerExitError,
  ZcodeAppServerRequestError,
  ZcodeAppServerTimeoutError
} from './zcode-app-server-errors'
import type {
  ZcodeAppServerConnection,
  ZcodeAppServerExit,
  ZcodeAppServerHandlers,
  ZcodeAppServerLaunch,
  ZcodeAppServerRequestOptions
} from './zcode-app-server-connection-types'
import { asJsonRecord } from './zcode-json-record'

export const DEFAULT_ZCODE_REQUEST_TIMEOUT_MS = 60_000

type PendingRequest = {
  method: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

function requestKey(id: number | string): string {
  return `${typeof id}:${String(id)}`
}

function readJsonRpcId(value: unknown): number | string | null {
  return typeof value === 'number' || typeof value === 'string' ? value : null
}

function buildExitError(
  managed: ReturnType<typeof spawnManagedProviderProcess>,
  cause?: Error
): Error {
  const exit = managed.exitStatus
  const stderr = managed.stderrTail()
  const detail = cause?.message
    ? cause.message
    : exit?.signal
      ? `zcode app-server exited with signal ${exit.signal}`
      : exit?.code !== null && exit?.code !== undefined
        ? `zcode app-server exited with code ${exit.code}`
        : 'zcode app-server exited'
  return new ZcodeAppServerExitError(
    stderr ? `${detail}\n${stderr}` : detail,
    exit?.code ?? null,
    exit?.signal ?? null,
    stderr,
    managed.processless,
    cause
  )
}

function buildExitFacts(
  managed: ReturnType<typeof spawnManagedProviderProcess>,
  closing: boolean,
  lastKillDelivered: boolean
): ZcodeAppServerExit {
  const exit = managed.exitStatus
  const root = managed.rootVerdict
  return {
    requestedClose: closing,
    code: exit?.code ?? null,
    signal: exit?.signal ?? null,
    processless: managed.processless,
    stderr: managed.stderrTail(),
    processExit: {
      root,
      workload: root === 'exited' ? 'exited' : 'unverifiable'
    },
    ...(lastKillDelivered ? { deathEvidenceKind: 'kill-delivered' as const } : {}),
    ...(exit?.outcomeLost ? { outcomeLost: true as const } : {})
  }
}

function dispatchJsonRpcRecord(
  record: Record<string, unknown>,
  pending: Map<string, PendingRequest>,
  handlers: ZcodeAppServerHandlers
): void {
  const id = readJsonRpcId(record.id)
  const method =
    typeof record.method === 'string' && record.method.length > 0 ? record.method : null

  if (id !== null && method === null) {
    const key = requestKey(id)
    const entry = pending.get(key)
    if (!entry) {
      return
    }
    pending.delete(key)
    const err = asJsonRecord(record.error)
    if (err) {
      const code = typeof err.code === 'number' ? err.code : -32000
      const message =
        typeof err.message === 'string' && err.message.trim()
          ? err.message
          : `zcode app-server request "${entry.method}" failed (${code})`
      entry.reject(new ZcodeAppServerRequestError(entry.method, code, message, err.data))
    } else {
      entry.resolve(record.result)
    }
    return
  }

  if (id !== null && method !== null) {
    handlers.onRequest?.(method, record.params, id)
    return
  }

  if (method !== null) {
    handlers.onNotification?.(method, record.params)
    return
  }

  handlers.onUnhandledFrame?.('frame:unrecognized', record)
}

function sendJsonRpcRequest(
  id: number,
  method: string,
  params: unknown,
  requestOptions: ZcodeAppServerRequestOptions | undefined,
  pending: Map<string, PendingRequest>,
  writeLine: (payload: Record<string, unknown>, signal?: AbortSignal) => Promise<void>
): Promise<unknown> {
  const key = requestKey(id)
  const timeoutMs =
    requestOptions?.timeoutMs === undefined
      ? DEFAULT_ZCODE_REQUEST_TIMEOUT_MS
      : requestOptions.timeoutMs

  return new Promise<unknown>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const writeAbort = new AbortController()
    const signal = requestOptions?.signal
    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      signal?.removeEventListener('abort', onAbort)
    }
    const rejectOnce = (error: Error): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      pending.delete(key)
      reject(error)
    }
    const onAbort = (): void => {
      const err =
        signal?.reason instanceof Error
          ? signal.reason
          : new Error(`zcode app-server request "${method}" aborted`)
      writeAbort.abort(err)
      rejectOnce(err)
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (timeoutMs !== null) {
      timer = setTimeout(() => {
        const err = withProviderRequestTimeout(new ZcodeAppServerTimeoutError(method, timeoutMs), {
          method,
          timeoutMs
        })
        writeAbort.abort(err)
        rejectOnce(err)
      }, timeoutMs)
    }
    pending.set(key, {
      method,
      resolve: (value) => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        resolve(value)
      },
      reject: (error) => {
        rejectOnce(error)
      }
    })
    void writeLine(
      { id, method, ...(params === undefined ? {} : { params }) },
      writeAbort.signal
    ).catch((error: unknown) => {
      rejectOnce(error instanceof Error ? error : new Error(String(error)))
    })
  })
}

export function createZcodeAppServerConnection(
  launch: ZcodeAppServerLaunch,
  handlers: ZcodeAppServerHandlers = {},
  options: { spawnImpl?: ProviderProcessSpawner; lifetime?: 'session' | 'one-shot' } = {}
): ZcodeAppServerConnection {
  const managed = spawnManagedProviderProcess(launch, {
    spawnImpl: options.spawnImpl ?? spawnProcess,
    site: 'zcode-app-server-teardown',
    ...(options.lifetime ? { lifetime: options.lifetime } : {})
  })
  const { child } = managed
  const spawned = awaitProviderChildSpawn(child).then(() => undefined)

  const pending = new Map<string, PendingRequest>()
  let nextRequestId = 1
  let closing = false
  let closesInFlight = 0
  let exitReported = false
  let terminalError: Error | null = null
  let lastKillDelivered = false

  const failPending = (error: Error): void => {
    const entries = [...pending.values()]
    pending.clear()
    for (const entry of entries) {
      entry.reject(error)
    }
  }

  const handleEnd = (cause?: Error, immediatePendingFail = false): void => {
    if (!terminalError) {
      terminalError = buildExitError(managed, cause)
      handlers.onClose?.(terminalError)
      if (immediatePendingFail) {
        failPending(terminalError)
      } else {
        afterProviderOutputDrains(child.stdout, () => failPending(terminalError!), child)
      }
    }
    withLostProviderOutcome(terminalError, child)
    if (managed.rootVerdict === 'exited' && closesInFlight === 0 && !exitReported) {
      exitReported = true
      handlers.onExit?.(terminalError, buildExitFacts(managed, closing, lastKillDelivered))
    }
  }

  const writer = new ProviderStdioWriteQueue(
    child.stdin,
    16 * 1024 * 1024,
    (error: Error) => {
      if (closing) {
        failPending(error)
        return
      }
      handleEnd(error, true)
      void managed.close()
    },
    {
      capacity: () => new Error('zcode app-server write queue exceeded capacity'),
      closed: () => terminalError ?? new Error('zcode app-server stdin closed')
    }
  )

  const writeLine = (payload: Record<string, unknown>, signal?: AbortSignal): Promise<void> => {
    if (terminalError || closing) {
      return Promise.reject(terminalError ?? new Error('zcode app-server connection is closed'))
    }
    return writer.write(`${JSON.stringify(payload)}\n`, signal)
  }

  child.on('error', (error) => handleEnd(error))
  managed.onExit(() => handleEnd())

  createProviderRecordReader({
    stdout: child.stdout,
    onRecord: (parsed, line) => {
      const record = asJsonRecord(parsed)
      if (!record) {
        handlers.onUnhandledFrame?.('frame:invalid-json', line)
        return
      }
      dispatchJsonRpcRecord(record, pending, handlers)
    },
    onRejected: (rejected) => {
      handlers.onUnhandledFrame?.(`frame:${rejected.kind}`, rejected)
    },
    onFatal: (error) => {
      handleEnd(error, true)
      void managed.close()
    }
  })

  const closeWith = async (
    requested: boolean,
    closeOptions?: ProviderProcessCloseOptions
  ): Promise<boolean> => {
    if (requested) {
      closing = true
    }
    closesInFlight += 1
    try {
      const result = await managed.close(undefined, closeOptions)
      if (result.killDelivered) {
        lastKillDelivered = true
      }
      return result.root === 'exited' || result.killDelivered === true
    } finally {
      closesInFlight -= 1
      if (managed.rootVerdict === 'exited' && closesInFlight === 0 && !exitReported) {
        handleEnd()
      }
    }
  }

  return {
    get pid() {
      return child.pid
    },
    get closed() {
      return terminalError !== null || closing
    },
    spawned,
    stderrTail: () => managed.stderrTail(),
    request: <T = unknown>(
      method: string,
      params?: unknown,
      requestOptions?: ZcodeAppServerRequestOptions
    ): Promise<T> => {
      if (terminalError || closing) {
        return Promise.reject(terminalError ?? new Error('zcode app-server connection is closed'))
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: JSON-RPC caller specifies the expected method reply shape, validated defensively at each call site.
      return sendJsonRpcRequest(
        nextRequestId++,
        method,
        params,
        requestOptions,
        pending,
        writeLine
      ) as Promise<T>
    },
    notify: (method, params) => {
      if (terminalError || closing) {
        return
      }
      void writeLine({ method, ...(params === undefined ? {} : { params }) }).catch(() => {})
    },
    respond: (id, result) => {
      if (terminalError || closing) {
        return
      }
      void writeLine({ id, result }).catch(() => {})
    },
    respondWithError: (id, code, message, data) => {
      if (terminalError || closing) {
        return
      }
      void writeLine({
        id,
        error: { code, message, ...(data === undefined ? {} : { data }) }
      }).catch(() => {})
    },
    close: (closeOptions) => closeWith(true, closeOptions),
    forceClose: () => closeWith(false, { grace: 'brief' })
  }
}
