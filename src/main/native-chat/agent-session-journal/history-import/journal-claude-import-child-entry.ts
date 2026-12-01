import { resolve } from 'node:path'
import {
  pickAllowedEnv,
  RUNTIME_ENV_ALLOWLIST
} from '../../../ai-vault/scan-service/session-scanner-service-env'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import { journalSqlFailure } from '../journal-sql-failure'
import {
  observeClaudeImport,
  projectClaudeImportTailFirst,
  type ClaudeRecordLocation
} from './journal-claude-import-projection'
import { openClaudeImportSnapshot } from './journal-claude-import-snapshot'
import type {
  ClaudeImportChildCommand,
  ClaudeImportChildReply
} from './journal-claude-import-worker'
import type {
  ClaudeSelectionResult,
  ClaudeSelectionWorkerData
} from './journal-claude-selection-entry'

const abort = new AbortController()
const signal = abort.signal
process.once('disconnect', () => abort.abort())
let snapshot: Awaited<ReturnType<typeof openClaudeImportSnapshot>> | undefined
let work: Promise<void> = Promise.resolve()

function sendReply(reply: ClaudeImportChildReply, afterSend?: () => void) {
  if (!process.send) {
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
    snapshot = await openClaudeImportSnapshot(command.path, command.directory, command.sessionId)
    const observed = observeClaudeImport(command.path, command.source, signal)
    await snapshot.copy(observed.write, signal)
    await observed.end()
    const selection = await runSelectionWorker(
      command.selectionEntry,
      snapshot.root,
      command.precompactFlag,
      { sessionId: command.sessionId, hostTools: observed.hostTools() },
      signal
    )
    if (selection.selected.length === 0) {
      throw new Error('The saved conversation could not be read.')
    }
    const locations: ClaudeRecordLocation[] = []
    for (const selected of selection.selected) {
      const location = observed.locate(selected)
      if (!location) {
        throw new Error('The saved conversation has an unreadable selected message.')
      }
      locations.push(location)
    }
    const items = await projectClaudeImportTailFirst(
      snapshot.path,
      command.sessionId,
      selection.selected,
      locations,
      new Map(selection.normalized),
      signal
    )
    if (items.length === 0) {
      throw new Error('The saved conversation could not be read.')
    }
    const encodedItems = Buffer.from(JSON.stringify(items), 'utf8')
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
): Promise<ClaudeSelectionResult> {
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
    let result: ClaudeSelectionResult | undefined
    let failure: Error | undefined
    const onAbort = () => {
      void worker.terminate()
    }
    abortSignal.addEventListener('abort', onAbort, { once: true })
    worker.on(
      'message',
      (message: { ok: true; result: ClaudeSelectionResult } | { ok: false; message: string }) => {
        if (message.ok) {
          result = message.result
        } else {
          failure = new Error(message.message)
        }
      }
    )
    worker.on('error', (error) => {
      failure = error
    })
    // Wait for worker exit so the SDK V8 isolate and heap are released before projection/provider start.
    worker.once('exit', (code) => {
      abortSignal.removeEventListener('abort', onAbort)
      if (abortSignal.aborted) {
        reject(abortSignal.reason)
      } else if (code !== 0 || failure || !result) {
        reject(failure ?? new Error('The saved conversation could not be read.'))
      } else {
        resolveSelection(result)
      }
    })
  })
}

async function close() {
  const owned = snapshot
  snapshot = undefined
  try {
    await owned?.close(signal)
  } finally {
    process.disconnect?.()
  }
}
