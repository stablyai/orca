import { getHistoryRoot, listWslHistoryRootsAsync } from '../../pty/history/terminal-history-paths'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'

export type RepoHistoryMove = {
  worktreeIds: ReadonlyMap<string, string>
  historyRoot: string
  wslRoots: string[]
  orchestrationDbPath?: string
}

export async function relocateRepoHistories(
  worktreeIds: ReadonlyMap<string, string>,
  orchestrationDbPath?: string
): Promise<void> {
  const workerData: RepoHistoryMove = {
    worktreeIds,
    historyRoot: getHistoryRoot(),
    wslRoots: await listWslHistoryRootsAsync(),
    orchestrationDbPath
  }
  const entry = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'repo-relocation-history-worker-entry.js'
  )
  const worker = spawnWorkerThread(entry, { name: 'orca-repo-relocation', workerData })
  await new Promise<void>((resolve, reject) => {
    worker.once('error', reject)
    worker.once('exit', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`Repository history worker exited with code ${code}`))
      }
    })
  })
}
