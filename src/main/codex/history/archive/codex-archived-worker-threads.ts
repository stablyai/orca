import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'

let recorded: Promise<Set<string>> | null = null

function recordFile(): string {
  return join(getProfileUserDataPath(), 'codex-archived-worker-threads.txt')
}

function loadRecorded(): Promise<Set<string>> {
  recorded ??= readFile(recordFile(), 'utf8').then(
    (text) => new Set(text.split('\n').filter(Boolean)),
    (error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return new Set<string>()
      }
      recorded = null
      throw error
    }
  )
  return recorded
}

/** Threads Orca archived itself. Session History keeps listing them; ones the user archived stay hidden. */
export function readArchivedWorkerThreadIds(): Promise<ReadonlySet<string>> {
  return loadRecorded()
}

/** Written before the archive, so a quit in between cannot hide the conversation from history. */
export async function recordArchivedWorkerThread(threadId: string): Promise<void> {
  const ids = await loadRecorded()
  if (!ids.has(threadId)) {
    await appendFile(recordFile(), `${threadId}\n`)
    ids.add(threadId)
  }
}
