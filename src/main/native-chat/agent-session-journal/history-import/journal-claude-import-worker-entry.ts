import { parentPort, workerData } from 'node:worker_threads'
import { journalSqlFailure } from '../journal-sql-failure'
import type { ClaudeImportWorkerInput } from './journal-claude-import-worker'
import { openClaudeImportSnapshot } from './journal-claude-import-snapshot'
import { observeClaudeImport, projectClaudeImport } from './journal-claude-import-projection'
import { selectClaudeSnapshot } from './journal-claude-selection'

if (!parentPort) {
  throw new Error('Claude history import requires a worker port')
}

const port = parentPort
const input: ClaudeImportWorkerInput = workerData
const abort = new AbortController()
const signal = abort.signal
let snapshot: Awaited<ReturnType<typeof openClaudeImportSnapshot>> | undefined
let work = prepare()
port.on('message', (message: 'abort' | 'prove' | 'close') => {
  if (message === 'abort') {
    abort.abort()
    return
  }
  work = work.then(async () => {
    if (message === 'close') {
      await close()
      return
    }
    try {
      const witness = await snapshot?.prove(signal)
      port.postMessage({ type: 'proved', witness })
    } catch (error) {
      port.postMessage({ type: 'failed', error: journalSqlFailure(error) })
    }
  })
})

async function prepare() {
  try {
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(input.sessionId)) {
      throw new Error('The saved conversation could not be read.')
    }
    signal.throwIfAborted()
    snapshot = await openClaudeImportSnapshot(input.path, input.directory, input.sessionId)
    const observed = observeClaudeImport(input.path, input.source, signal)
    await snapshot.copy(observed.write, signal)
    const selected = await selectClaudeSnapshot(
      input.selectionEntry,
      input.executable,
      snapshot.root,
      input.precompactFlag,
      { sessionId: input.sessionId, hostTools: observed.hostTools() },
      signal
    )
    if (selected.length === 0) {
      throw new Error('The saved conversation could not be read.')
    }
    await observed.end()
    const items = await projectClaudeImport(
      snapshot.path,
      input.sessionId,
      selected,
      observed.locate,
      signal
    )
    if (items.length === 0) {
      throw new Error('The saved conversation could not be read.')
    }
    port.postMessage({ type: 'prepared', items })
  } catch (error) {
    port.postMessage({ type: 'failed', error: journalSqlFailure(error) })
    await close()
  }
}

async function close() {
  const owned = snapshot
  snapshot = undefined
  try {
    await owned?.close()
  } finally {
    port.close()
  }
}
