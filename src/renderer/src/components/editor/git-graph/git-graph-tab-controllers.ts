import { GitGraphHistoryController } from './git-graph-history-controller'
import {
  disposeRegisteredGitGraphHistory,
  registerGitGraphHistoryDisposer
} from './git-graph-disposer-registry'

const controllers = new Map<string, GitGraphHistoryController>()
export function gitGraphHistoryForTab(worktreeId: string): GitGraphHistoryController {
  const id = `${worktreeId}::git-graph`
  let controller = controllers.get(id)
  if (!controller) {
    controller = new GitGraphHistoryController(worktreeId)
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

export function closeGitGraphDetails(controller: GitGraphHistoryController): void {
  controller.actions.cancel()
  controller.view.setState({ detailsClosed: true })
}
