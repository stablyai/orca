import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawnHeavyWorker } from '../../../utility-worker-host/heavy-worker-spawn'
import { getForkedChildEntryPath } from '../../../worker-threads/forked-child-entry-path'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import { restoreJournalSqlFailure, type JournalSqlFailure } from '../journal-sql-failure'
import type { AdoptedTranscriptSource } from './adopted-transcript-source'
import type { AdoptedSourceWitness } from './journal-adopted-source-witness'

export type ClaudeImportWorkerInput = {
  path: string
  directory: string
  sessionId: string
  source?: AdoptedTranscriptSource
  precompactFlag?: string
  selectionEntry: string
  executable: string
}

type WorkerReply =
  | { type: 'prepared'; items: JournalReplacementItem[] }
  | { type: 'proved'; witness: AdoptedSourceWitness }
  | { type: 'failed'; error: JournalSqlFailure }

export type PreparedClaudeImport = {
  items: JournalReplacementItem[]
  prove: () => Promise<AdoptedSourceWitness>
  close: () => Promise<void>
}

export async function prepareClaudeImport(
  input: Omit<ClaudeImportWorkerInput, 'selectionEntry' | 'executable'>,
  signal?: AbortSignal,
  entries = claudeImportWorkerEntries()
): Promise<PreparedClaudeImport> {
  signal?.throwIfAborted()
  const worker = spawnHeavyWorker(entries.worker, {
    name: 'orca-claude-history-import',
    workerData: { ...input, selectionEntry: entries.selection, executable: process.execPath }
  })
  const exited = Promise.withResolvers<void>()
  let pending = Promise.withResolvers<WorkerReply>()
  let finished = false
  const abort = () => worker.postMessage('abort')
  signal?.addEventListener('abort', abort, { once: true })
  worker.on('message', (message: WorkerReply) => pending.resolve(message))
  worker.on('error', (error) => pending.reject(error))
  worker.once('exit', () => {
    finished = true
    signal?.removeEventListener('abort', abort)
    pending.reject(new Error('The saved conversation reader stopped.'))
    exited.resolve()
  })
  try {
    const prepared = await readReply(pending.promise, 'prepared')
    return {
      items: prepared.items,
      async prove() {
        signal?.throwIfAborted()
        if (finished) {
          throw new Error('The saved conversation reader stopped.')
        }
        pending = Promise.withResolvers<WorkerReply>()
        worker.postMessage('prove')
        return (await readReply(pending.promise, 'proved')).witness
      },
      close
    }
  } catch (error) {
    await close()
    signal?.throwIfAborted()
    throw error
  }

  async function close() {
    if (!finished) {
      worker.postMessage('close')
      await exited.promise
    }
  }
}

async function readReply<Type extends 'prepared' | 'proved'>(
  pending: Promise<WorkerReply>,
  type: Type
): Promise<Extract<WorkerReply, { type: Type }>> {
  const reply = await pending
  if (reply.type === 'failed') {
    throw restoreJournalSqlFailure(reply.error)
  }
  if (reply.type !== type) {
    throw new Error('Unexpected saved conversation reader reply.')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the discriminator has been checked above.
  return reply as Extract<WorkerReply, { type: Type }>
}

function claudeImportWorkerEntries() {
  const layout = currentWorkerEntryLayout(__dirname)
  const worker = resolveWorkerThreadEntryPath(layout, 'journal-claude-import-worker-entry.js')
  const selectionName = 'journal-claude-selection-entry.js'
  const adjacent = join(dirname(worker), selectionName)
  return {
    worker,
    selection:
      (layout.isPackaged && layout.resourcesPath) || !existsSync(adjacent)
        ? getForkedChildEntryPath(selectionName)
        : adjacent
  }
}
