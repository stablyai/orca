import { isMainThread, workerData } from 'node:worker_threads'
import { rewriteWslMoveOrchestrationHistoryFile } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-orchestration-history-rewrite'
import {
  renameShellHistories,
  renameTerminalSessions
} from '../../wsl/filesystem/wsl-drive-unc-conversion-stores'
import type { RepoHistoryMove } from './repo-relocation-history'

if (isMainThread) {
  throw new Error('Repository history migration requires a worker thread')
}

const { worktreeIds, historyRoot, wslRoots, orchestrationDbPath }: RepoHistoryMove = workerData
const failures: unknown[] = []
function attempt(move: () => void): void {
  try {
    move()
  } catch (error) {
    failures.push(error)
  }
}

attempt(() => renameTerminalSessions(historyRoot, worktreeIds))
for (const root of [historyRoot, ...wslRoots]) {
  attempt(() => renameShellHistories(root, worktreeIds, 'fail'))
}
if (orchestrationDbPath) {
  attempt(() =>
    rewriteWslMoveOrchestrationHistoryFile(orchestrationDbPath, {
      inScope: (id) => worktreeIds.has(id),
      worktreeId: (id) => worktreeIds.get(id) ?? id
    })
  )
}
if (failures.length) {
  const collision = failures.find(
    (error) => error instanceof Error && error.message.startsWith('Shell history collision')
  )
  if (collision) {
    throw collision
  }
  throw new AggregateError(failures, 'Some repository histories could not be moved')
}
