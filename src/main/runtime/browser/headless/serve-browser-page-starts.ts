// Headless pages whose tab main wrote and whose page is still starting: one start each, and a close
// that lands meanwhile is kept until the start ends.

import { BrowserError } from '../../../browser/browser-error'

type StartResult = { browserPageId: string }

export class StartingServeBrowserPages {
  private readonly running = new Map<
    string,
    { worktreeId: string; promise: Promise<StartResult>; cancelled: boolean }
  >()

  /** Only the owning workspace can join a pending create. */
  join(worktreeId: string, pageId: string): Promise<StartResult> | undefined {
    const opening = this.running.get(pageId)
    if (opening && worktreeId !== opening.worktreeId) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${pageId} was not found in this worktree.`
      )
    }
    return opening?.promise
  }

  wait(worktreeId: string | undefined, pageId: string): Promise<boolean> | undefined {
    const opening = this.running.get(pageId)
    if (!opening) {
      return undefined
    }
    if (worktreeId !== undefined && worktreeId !== opening.worktreeId) {
      return Promise.resolve(false)
    }
    return opening.promise.then(
      () => true,
      () => false
    )
  }

  has(pageId: string): boolean {
    return this.running.has(pageId)
  }

  /** Registered before `start` yields, so no second caller starts the page meanwhile. */
  run(
    { worktreeId, pageId }: { worktreeId: string; pageId: string },
    start: () => Promise<StartResult>
  ): Promise<StartResult> {
    const promise = start().finally(() => this.running.delete(pageId))
    this.running.set(pageId, { worktreeId, promise, cancelled: false })
    return promise
  }

  /** The page's tab was closed while it started: the start stops it once it runs. */
  cancel(worktreeId: string, pageId: string): void {
    const opening = this.running.get(pageId)
    if (opening?.worktreeId === worktreeId) {
      opening.cancelled = true
    }
  }

  isCancelled(pageId: string): boolean {
    return this.running.get(pageId)?.cancelled === true
  }
}
