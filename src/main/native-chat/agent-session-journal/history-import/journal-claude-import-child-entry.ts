import { resolve } from 'node:path'
import {
  pickAllowedEnv,
  RUNTIME_ENV_ALLOWLIST
} from '../../../ai-vault/scan-service/session-scanner-service-env'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import { journalSqlFailure } from '../journal-sql-failure'
import { observeClaudeImport } from './journal-claude-import-projection'
import { openClaudeImportSnapshot } from './journal-claude-import-snapshot'
import type {
  ClaudeImportChildCommand,
  ClaudeImportChildReply
} from './journal-claude-import-worker'
import type { ClaudeSelectionWorkerData } from './journal-claude-selection-entry'

const abort = new AbortController()
const signal = abort.signal
process.once('disconnect', () => abort.abort())
let snapshot: Awaited<ReturnType<typeof openClaudeImportSnapshot>> | undefined
let work: Promise<void> = Promise.resolve()
let closing: Promise<void> | undefined

function sendReply(reply: ClaudeImportChildReply, afterSend?: () => void) {
  if (!process.connected || !process.send) {
    afterSend?.()
    return
  }
  process.send(reply, () => afterSend?.())
}

process.on('message', (message: ClaudeImportChildCommand) => {
  if (message.type === 'abort') {
    abort.abort()
    return
  }
  work = work.then(async () => {
    if (message.type === 'start') {
      await prepare(message)
      return
    }
    if (message.type === 'close') {
      await close()
      return
    }
    try {
      const witness = await snapshot?.prove(signal)
      if (!witness) {
        throw new Error('The saved conversation reader stopped.')
      }
      sendReply({ type: 'proved', witness })
    } catch (error) {
      sendReply({ type: 'failed', error: journalSqlFailure(error) })
    }
  })
})

async function prepare(command: Extract<ClaudeImportChildCommand, { type: 'start' }>) {
  try {
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(command.sessionId)) {
      throw new Error('The saved conversation could not be read.')
    }
    signal.throwIfAborted()
    snapshot = await openClaudeImportSnapshot(
      command.path,
      command.directory,
      command.sessionId,
      command.snapshotName
    )
    let observed: ReturnType<typeof observeClaudeImport> | undefined = observeClaudeImport(
      command.path,
      command.source,
      signal
    )
    await snapshot.copy(observed.write, signal)
    await observed.end()
    const selectionPromise = (() => {
      const hostTools = observed.hostTools()
      const { positions, queuedPositions, parentByUuid, preservedMetaUuids } =
        observed.locationMaps()
      const promise = runSelectionWorker(
        command.selectionEntry,
        snapshot.root,
        command.precompactFlag,
        {
          sessionId: command.sessionId,
          snapshotPath: snapshot.path,
          hostTools,
          positions,
          queuedPositions,
          parentByUuid: preservedMetaUuids.size > 0 ? parentByUuid : new Map(),
          preservedMetaUuids
        },
        signal
      )
      observed.release()
      return promise
    })()
    observed = undefined
    const encodedItems = await selectionPromise
    sendReply({ type: 'prepared', encodedItems })
  } catch (error) {
    sendReply({ type: 'failed', error: journalSqlFailure(error) }, () => {
      void close()
    })
  }
}

function runSelectionWorker(
  entry: string,
  root: string,
  precompactFlag: string | undefined,
  workerData: ClaudeSelectionWorkerData,
  abortSignal: AbortSignal
): Promise<Uint8Array> {
  abortSignal.throwIfAborted()
  return new Promise((resolveSelection, reject) => {
    const worker = spawnWorkerThread(resolve(entry), {
      name: 'orca-claude-history-selection',
      workerData,
      execArgv: [],
      env: {
        ...pickAllowedEnv(RUNTIME_ENV_ALLOWLIST, process.env, process.platform),
        CLAUDE_CONFIG_DIR: root,
        ...(precompactFlag === undefined
          ? {}
          : { CLAUDE_CODE_DISABLE_PRECOMPACT_SKIP: precompactFlag })
      }
    })
    let encodedItems: Uint8Array | undefined
    let failure: Error | undefined
    const onAbort = () => {
      void worker.terminate()
    }
    abortSignal.addEventListener('abort', onAbort, { once: true })
    worker.on(
      'message',
      (message: { ok: true; encodedItems: Uint8Array } | { ok: false; message: string }) => {
        if (message.ok) {
          encodedItems = message.encodedItems
        } else {
          failure = new Error(message.message)
        }
      }
    )
    worker.on('error', (error) => {
      failure = error
    })
    // Wait for worker exit so the SDK and projection isolate are released before provider start.
    worker.once('exit', (code) => {
      abortSignal.removeEventListener('abort', onAbort)
      if (abortSignal.aborted) {
        reject(abortSignal.reason)
      } else if (code !== 0 || failure || !encodedItems) {
        reject(failure ?? new Error('The saved conversation could not be read.'))
      } else {
        resolveSelection(encodedItems)
      }
    })
  })
}

function close(): Promise<void> {
  return (closing ??= closeSnapshot())
}

async function closeSnapshot() {
  const removed = await snapshot?.close(signal).catch(() => false)
  sendReply({ type: 'closed', snapshotRetained: removed !== true }, () => {
    if (process.connected) {
      process.disconnect?.()
    }
  })
}
