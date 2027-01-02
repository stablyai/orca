import type { Worker } from 'node:worker_threads'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import type {
  JournalSqlRequest,
  JournalSqlResponse,
  JournalSqlTiming
} from './journal-sql-protocol'
import { prepareJournalSqlRequest } from './journal-sql-ready-batch'
import { restoreJournalSqlFailure } from '../journal-sql-failure'
import { journalOpenRefusal } from '../replay/journal-open-failure'
import {
  journalStoredOutputWritesForLaunch,
  watchJournalStoredOutputRollout
} from '../output/journal-stored-output-rollout'
import {
  journalTextTailWritesForLaunch,
  watchJournalTextTailRollout
} from '../text-tail/journal-text-tail-rollout'
import { setJournalTextTailWrites } from '../text-tail/journal-text-tail-writes'
import type { JournalSqlWriterStallReport } from './journal-sql-writer-stall-report'
import type { JournalSqlWriteVolumeReport } from './journal-sql-write-volume-report'

export class JournalIndeterminateWriteError extends Error {
  override readonly name = 'JournalIndeterminateWriteError'
}

export const JOURNAL_WRITER_EXITED_CODE = 'journal_writer_exited'

export function journalWriterExitedError(code: number): Error {
  return Object.assign(new Error(`journal SQL owner exited (${code})`), {
    code: JOURNAL_WRITER_EXITED_CODE
  })
}

export type JournalSqlWorkerSpawnParams = {
  workerPath: string
  filename: string
  stateDirectory: string
  storedOutputWrites: boolean
  textTailWrites: boolean
  measureWriteVolume: boolean
  initialized: boolean
  onMessage: (
    worker: Worker,
    ready: PromiseWithResolvers<boolean>,
    response: JournalSqlResponse
  ) => void
  onError: (worker: Worker, error: Error) => void
  onExit: (worker: Worker, code: number) => void
}

export type JournalSqlWorkerHandle = {
  worker: Worker
  ready: PromiseWithResolvers<boolean>
  exited: PromiseWithResolvers<void>
}

export function defaultJournalSqlWorkerPath(dirname: string): string {
  return resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(dirname),
    'journal-sql-worker-entry.js'
  )
}

let shutdownFlag: Int32Array<SharedArrayBuffer> | undefined

function journalShutdownFlag(): Int32Array<SharedArrayBuffer> {
  return (shutdownFlag ??= new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)))
}

// SQLite's busy wait blocks messages. The same flag also covers writers reopened after idle.
export function stopJournalLockRetries(): void {
  Atomics.store(journalShutdownFlag(), 0, 1)
}

export function spawnJournalSqlWorker(params: JournalSqlWorkerSpawnParams): JournalSqlWorkerHandle {
  const worker = spawnWorkerThread(params.workerPath, {
    name: 'orca-journal-sql-writer',
    workerData: {
      shuttingDown: journalShutdownFlag(),
      filename: params.filename,
      stateDirectory: params.stateDirectory,
      storedOutputWrites: params.storedOutputWrites,
      textTailWrites: params.textTailWrites,
      measureWriteVolume: params.measureWriteVolume,
      initialized: params.initialized
    },
    execArgv: []
  })
  const ready = Promise.withResolvers<boolean>()
  ready.promise.catch(() => {})
  const exited = Promise.withResolvers<void>()
  worker.on('message', (response: JournalSqlResponse) => params.onMessage(worker, ready, response))
  worker.on('error', (error) => params.onError(worker, error))
  worker.once('exit', (code) => {
    exited.resolve()
    params.onExit(worker, code)
  })
  return { worker, ready, exited }
}

export type PendingJournalSqlRequest = {
  resolve: (response: JournalSqlResponse) => void
  reject: (error: Error) => void
  write: boolean
  postedAt: number
  command: JournalSqlRequest['command']
}

export function sendJournalSqlWorkerRequest(
  worker: Worker,
  id: number,
  command: JournalSqlRequest['command'],
  pending: Map<number, PendingJournalSqlRequest>,
  onPostError: () => void
): Promise<JournalSqlResponse> {
  return new Promise((resolve, reject) => {
    pending.set(id, {
      resolve,
      reject,
      write:
        command.type !== 'close' &&
        !(command.type === 'maintenance' && command.operation.kind === 'projection-state'),
      postedAt: performance.now(),
      command
    })
    try {
      worker.postMessage(prepareJournalSqlRequest(id, command))
    } catch (error) {
      pending.delete(id)
      onPostError()
      reject(error)
    }
  })
}

export async function terminateJournalSqlWorker(
  worker: Worker,
  exited: Promise<void>
): Promise<void> {
  try {
    await worker.terminate()
  } finally {
    await exited
  }
}

export async function closeJournalSqlWorker(
  handle: JournalSqlWorkerHandle,
  failed: boolean,
  sendClose: (worker: Worker) => Promise<unknown>,
  onCloseError: (error: Error) => void
): Promise<void> {
  if (failed) {
    await terminateJournalSqlWorker(handle.worker, handle.exited.promise)
    return
  }
  try {
    await sendClose(handle.worker)
  } catch (error) {
    onCloseError(error instanceof Error ? error : new Error(String(error)))
    await terminateJournalSqlWorker(handle.worker, handle.exited.promise)
    throw error
  }
  await handle.exited.promise
}

function extractInstalledRecordsResponse(response: JournalSqlResponse) {
  if (
    response.type !== 'maintenance' ||
    !response.result ||
    typeof response.result !== 'object' ||
    !('kind' in response.result) ||
    response.result.kind !== 'records'
  ) {
    throw new Error('journal writer returned no installed records')
  }
  return response.result.records
}

export function installJournalSqlRecords(
  request: (command: JournalSqlRequest['command']) => Promise<JournalSqlResponse>,
  onInstalled: () => void,
  onFinally: () => void
) {
  return request({ type: 'maintenance', operation: { kind: 'records-install' } })
    .then((res) => {
      const records = extractInstalledRecordsResponse(res)
      onInstalled()
      return records
    })
    .finally(onFinally)
}

export function extractCommitResponse(response: JournalSqlResponse) {
  if (response.type !== 'committed') {
    throw new Error('journal writer returned no commit')
  }
  return response.commit
}

export function extractEffectsResponse(response: JournalSqlResponse) {
  if (response.type !== 'effects') {
    throw new Error('journal writer returned no effects')
  }
  return response.results
}

export function extractMaintenanceResponse(response: JournalSqlResponse) {
  if (response.type !== 'maintenance') {
    throw new Error('journal writer returned no maintenance result')
  }
  return response.result
}

/** The chat handles whose saved position is now unknown, or null when shared records may be. */
export function journalHandlesLeftUnanswered(
  commands: readonly JournalSqlRequest['command'][]
): string[] | null {
  const handles: string[] = []
  for (const command of commands) {
    if (command.type === 'effects') {
      return null
    }
    if (command.type === 'write') {
      if (command.command.effects?.length || command.command.forkInstall) {
        return null
      }
      handles.push(command.command.target.ownerToken)
    }
  }
  return handles
}

export function rejectPendingJournalSqlRequests(
  pending: Map<number, PendingJournalSqlRequest>,
  error: Error
): void {
  for (const entry of pending.values()) {
    entry.reject(
      entry.write
        ? new JournalIndeterminateWriteError('journal owner exited before write acknowledgement', {
            cause: error
          })
        : error
    )
  }
  pending.clear()
}

/** Proven corruption or a newer Orca's schema stays kept; other pre-ready reopen failures release. */
export function isPermanentJournalOpenFailure(error: unknown): boolean {
  const refusal = journalOpenRefusal(error)
  return (
    refusal.code === 'agent_session_journal_unreadable' &&
    (refusal.details?.reason === 'journalCorrupt' ||
      refusal.details?.reason === 'journalWrittenByNewerOrca')
  )
}

export function settleJournalSqlResponse(
  response: Exclude<JournalSqlResponse, { type: 'ready' }>,
  pendingMap: Map<number, PendingJournalSqlRequest>,
  deps: {
    stalls: JournalSqlWriterStallReport
    writeVolume: JournalSqlWriteVolumeReport | undefined
    onTiming: ((roundTripMs: number, timing: JournalSqlTiming | undefined) => void) | undefined
    onComplete: (command: JournalSqlRequest['command'], response: JournalSqlResponse) => void
    onFailed?: (command: JournalSqlRequest['command']) => void
    onFail: (error: Error, unanswered?: JournalSqlRequest['command']) => void
    onIdle: () => void
  }
): void {
  const pending = response.id === undefined ? undefined : pendingMap.get(response.id)
  if (response.id !== undefined) {
    pendingMap.delete(response.id)
  }
  if (pending && 'timing' in response) {
    const roundTripMs = performance.now() - pending.postedAt
    deps.stalls.record(roundTripMs, response.timing)
    deps.writeVolume?.record(response.timing?.op, response.writeVolume)
    deps.onTiming?.(roundTripMs, response.timing)
  }
  if (response.type === 'failed') {
    const cause = restoreJournalSqlFailure(response.error)
    if (pending) {
      deps.onFailed?.(pending.command)
    }
    pending?.reject(
      response.outcome === 'indeterminate'
        ? new JournalIndeterminateWriteError('journal commit outcome is unknown', { cause })
        : cause
    )
    if (response.fatal || response.id === undefined) {
      deps.onFail(cause, response.outcome === 'indeterminate' ? pending?.command : undefined)
    } else {
      deps.onIdle()
    }
    return
  }
  if (pending) {
    deps.onComplete(pending.command, response)
    pending.resolve(response)
  }
  deps.onIdle()
}

export type JournalSqlRolloutState = {
  storedOutputWrites: boolean
  textTailWrites: boolean
  stop: () => void
}

export function startJournalSqlRolloutWatches(callbacks: {
  postControl: (command: JournalSqlRequest['command']) => void
  onStoredOutputWrites: (enabled: boolean) => void
}): JournalSqlRolloutState {
  const state: JournalSqlRolloutState = {
    storedOutputWrites: journalStoredOutputWritesForLaunch(),
    textTailWrites: journalTextTailWritesForLaunch(),
    stop: () => {}
  }
  setJournalTextTailWrites(state.textTailWrites)
  const stopStoredOutput = watchJournalStoredOutputRollout(state.storedOutputWrites, (enabled) => {
    state.storedOutputWrites = enabled
    callbacks.postControl({ type: 'stored-output-writes', enabled })
    callbacks.onStoredOutputWrites(enabled)
  })
  const stopTextTail = watchJournalTextTailRollout(state.textTailWrites, (enabled) => {
    state.textTailWrites = enabled
    setJournalTextTailWrites(enabled)
    callbacks.postControl({ type: 'text-tail-writes', enabled })
  })
  state.stop = () => {
    stopStoredOutput()
    stopTextTail()
  }
  return state
}
