import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../../../../worker-threads/worker-thread-spawn'
import { SCHEMA_VERSION } from '../contract-constants'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../../worker-threads/worker-thread-entry-path'
import type { OrchestrationSchemaFingerprint } from '../schema/prepare-orchestration-schema'
import { ORCHESTRATION_SCHEMA_PREP_ENTRY_FILENAME } from './orchestration-schema-prep-protocol'

const PREPARE_TIMEOUT_MS = 30_000

export type OrchestrationSchemaPrepWorker = Pick<Worker, 'on' | 'off' | 'unref' | 'terminate'>

type OrchestrationSchemaPrepOptions = {
  timeoutMs?: number
  spawn?: (dbPath: string) => OrchestrationSchemaPrepWorker
}

type InFlightPreparation = {
  promise: Promise<OrchestrationSchemaFingerprint | null>
  cancel(): void
}

const inFlight = new Map<string, InFlightPreparation>()
const preparedFingerprints = new Map<string, OrchestrationSchemaFingerprint>()

function spawnOrchestrationSchemaPrepWorker(dbPath: string): OrchestrationSchemaPrepWorker {
  const entry = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    ORCHESTRATION_SCHEMA_PREP_ENTRY_FILENAME
  )
  return spawnWorkerThread(entry, {
    name: 'orca-orchestration-schema-prep',
    workerData: { filename: dbPath }
  })
}

function preparedFingerprint(message: unknown): OrchestrationSchemaFingerprint | null {
  if (
    typeof message !== 'object' ||
    message === null ||
    !('type' in message) ||
    message.type !== 'prepared' ||
    !('fingerprint' in message) ||
    typeof message.fingerprint !== 'object' ||
    message.fingerprint === null ||
    !('userVersion' in message.fingerprint) ||
    !('schemaVersion' in message.fingerprint)
  ) {
    return null
  }
  const { userVersion, schemaVersion } = message.fingerprint
  if (
    typeof userVersion !== 'number' ||
    userVersion !== SCHEMA_VERSION ||
    typeof schemaVersion !== 'number' ||
    !Number.isSafeInteger(schemaVersion)
  ) {
    return null
  }
  return { userVersion, schemaVersion }
}

/**
 * Prepares an existing database file's persistent schema off main. Single-flight per path; a worker that
 * is absent, fails, times out or is cancelled resolves null after its connection is gone, so main can
 * safely run the synchronous path. In-memory and missing files resolve null without spawning.
 */
export function prepareOrchestrationSchemaOffMain(
  dbPath: string,
  options: OrchestrationSchemaPrepOptions = {}
): Promise<OrchestrationSchemaFingerprint | null> {
  if (!dbPath || dbPath === ':memory:') {
    return Promise.resolve(null)
  }
  const existing = inFlight.get(dbPath)
  if (existing) {
    return existing.promise
  }

  const timeoutMs = options.timeoutMs ?? PREPARE_TIMEOUT_MS
  let worker: OrchestrationSchemaPrepWorker | null = null
  let settled = false
  let terminating: Promise<unknown> | null = null
  let timer: NodeJS.Timeout | undefined
  const { promise, resolve: resolvePromise } =
    Promise.withResolvers<OrchestrationSchemaFingerprint | null>()

  const settle = (value: OrchestrationSchemaFingerprint | null): void => {
    if (settled) {
      return
    }
    settled = true
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (inFlight.get(dbPath) === entry) {
      inFlight.delete(dbPath)
    }
    if (value !== null) {
      preparedFingerprints.set(dbPath, value)
    } else {
      preparedFingerprints.delete(dbPath)
    }
    resolvePromise(value)
  }

  const terminate = (): void => {
    if (settled || terminating) {
      return
    }
    let stop: Promise<number> | undefined
    try {
      stop = worker?.terminate()
    } catch {
      stop = undefined
    }
    terminating = Promise.resolve(stop).then(
      () => undefined,
      () => undefined
    )
    void terminating.then(() => settle(null))
  }

  const onMessage = (message: unknown): void => {
    if (terminating) {
      return
    }
    // The worker closes its connection before posting, so its result or failure needs no exit wait.
    settle(preparedFingerprint(message))
  }
  const onError = (): void => {
    terminate()
  }
  const onExit = (): void => {
    settle(null)
  }

  timer = setTimeout(terminate, timeoutMs)
  timer.unref()

  const entry: InFlightPreparation = { promise, cancel: terminate }
  inFlight.set(dbPath, entry)

  try {
    worker = (options.spawn ?? spawnOrchestrationSchemaPrepWorker)(dbPath)
    worker.unref?.()
    worker.on('message', onMessage)
    worker.on('error', onError)
    worker.on('exit', onExit)
  } catch {
    settle(null)
  }
  return promise
}

/** Consumes one prepared fingerprint for `dbPath`, or cancels any still-running preparation. */
export function takePreparedOrchestrationSchema(
  dbPath: string
): OrchestrationSchemaFingerprint | undefined {
  const prepared = preparedFingerprints.get(dbPath)
  if (prepared) {
    preparedFingerprints.delete(dbPath)
    return prepared
  }
  cancelOrchestrationSchemaPreparation(dbPath)
  return undefined
}

/** Cancels in-flight preparation and clears any cached fingerprint for one path, or all paths when omitted. */
export function cancelOrchestrationSchemaPreparation(dbPath?: string): void {
  if (dbPath !== undefined) {
    preparedFingerprints.delete(dbPath)
    inFlight.get(dbPath)?.cancel()
    return
  }
  preparedFingerprints.clear()
  for (const preparation of inFlight.values()) {
    preparation.cancel()
  }
}
