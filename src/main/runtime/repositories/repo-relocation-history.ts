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

type WorktreeMove = [string, string]

/** Free destinations first. No batch can consume a directory it just populated on retry. */
export function worktreeMoveBatches(pairs: WorktreeMove[]): WorktreeMove[][] {
  const batches: WorktreeMove[][] = []
  let remaining = pairs
  while (remaining.length) {
    const targets = new Set(remaining.map(([, to]) => to))
    const batch: WorktreeMove[] = []
    const dependencies: WorktreeMove[] = []
    for (const pair of remaining) {
      if (targets.has(pair[0]) && pair[0] !== pair[1]) {
        dependencies.push(pair)
      } else {
        batch.push(pair)
      }
    }
    if (!batch.length) {
      throw new Error('Cyclic worktree relocation')
    }
    batches.push(batch)
    remaining = dependencies
  }
  return batches.toReversed()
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
