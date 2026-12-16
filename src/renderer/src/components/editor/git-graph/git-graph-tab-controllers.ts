import { GitGraphHistoryController } from './git-graph-history-controller'
import {
  disposeRegisteredGitGraphHistory,
  registerGitGraphHistoryDisposer
} from './git-graph-disposer-registry'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

const controllers = new Map<string, GitGraphHistoryController>()
export function gitGraphHistoryForTab(
  fileId: string,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): GitGraphHistoryController {
  const id = fileId
  let controller = controllers.get(id)
  if (!controller) {
    controller = new GitGraphHistoryController(worktreeId, { executionHostId })
    const created = controller
    controllers.set(id, created)
    registerGitGraphHistoryDisposer(id, () => {
      if (controllers.get(id) === created) {
        controllers.delete(id)
      }
      created.dispose()
    })
  }
  return controller
}

export function disposeGitGraphHistory(tabId: string): void {
  disposeRegisteredGitGraphHistory(tabId)
}

export function setGitGraphViewport(
  controller: GitGraphHistoryController,
  field: 'scrollOffset' | 'graphWidth',
  value: number
): void {
  controller[field] = value
}

export function getGitGraphViewport(
  controller: GitGraphHistoryController,
  field: 'scrollOffset' | 'graphWidth'
): number {
  return controller[field]
}
