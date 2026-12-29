import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'

// One line per change: an id Orca archived, or `-` and an id that is no longer in Orca's archive.
const FORGOTTEN = '-'

let recorded: Promise<Set<string>> | null = null
let writes: Promise<unknown> = Promise.resolve()
let revision = 0

function recordFile(): string {
  return join(getProfileUserDataPath(), 'codex-archived-worker-threads.txt')
}

function parseRecorded(text: string): Set<string> {
  const ids = new Set<string>()
  for (const line of text.split('\n')) {
    if (line.startsWith(FORGOTTEN)) {
      ids.delete(line.slice(FORGOTTEN.length))
    } else if (line) {
      ids.add(line)
    }
  }
  return ids
}

function loadRecorded(): Promise<Set<string>> {
  recorded ??= readFile(recordFile(), 'utf8').then(parseRecorded, (error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return new Set<string>()
    }
    recorded = null
    throw error
  })
  return recorded
}

/** Threads Orca archived itself. Session History keeps listing them; ones the user archived stay hidden. */
export async function readArchivedWorkerThreadIds(): Promise<ReadonlySet<string>> {
  return loadRecorded()
}

/** Changes whenever a history list read before may miss a thread Orca archived or restored. */
export function archivedWorkerThreadsRevision(): number {
  return revision
}

export function noteArchivedWorkerThreadMoved(): void {
  revision++
}

// In order, so the last change to a thread is also the last line about it.
function writeInOrder(write: () => Promise<void>): Promise<void> {
  const turn = writes.then(write)
  writes = turn.catch(() => undefined)
  return turn
}

/** Written before the archive, so a quit in between cannot hide the conversation from history. */
export function recordArchivedWorkerThread(threadId: string): Promise<void> {
  return writeInOrder(async () => {
    const ids = await loadRecorded()
    if (!ids.has(threadId)) {
      await appendFile(recordFile(), `${threadId}\n`)
      ids.add(threadId)
      noteArchivedWorkerThreadMoved()
    }
  })
}

/** For a thread that is live again, so one the user archives later is theirs to hide. */
export async function forgetArchivedWorkerThread(threadId: string): Promise<void> {
  const id = threadId.toLowerCase()
  try {
    await writeInOrder(async () => {
      const ids = await loadRecorded()
      if (ids.has(id)) {
        await appendFile(recordFile(), `${FORGOTTEN}${id}\n`)
        ids.delete(id)
        noteArchivedWorkerThreadMoved()
      }
    })
  } catch (error) {
    console.warn('[codex] could not forget a restored worker thread', id, error)
  }
}
