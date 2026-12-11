// Headless pages whose tab main wrote and whose page is still starting: one start each, and a close
// that lands meanwhile is kept until the start ends.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'

export class StartingServeBrowserPages {
  private readonly running = new Map<string, Promise<unknown>>()
  private readonly cancelled = new Set<string>()

  /** The start in flight, which every other caller for the page waits on. */
  get(pageId: string): Promise<unknown> | undefined {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return undefined
    }
    return this.running.get(pageId)
  }

  has(pageId: string): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return false
    }
    return this.running.has(pageId)
  }

  /** Registered before `start` yields, so no second caller starts the page meanwhile. */
  run<T>(pageId: string, start: () => Promise<T>): Promise<T> {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return start()
    }
    const running = start().finally(() => {
      this.running.delete(pageId)
      this.cancelled.delete(pageId)
    })
    this.running.set(pageId, running)
    return running
  }

  /** The page's tab was closed while it started: the start stops it once it runs. */
  cancel(pageId: string): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    if (this.running.has(pageId)) {
      this.cancelled.add(pageId)
    }
  }

  isCancelled(pageId: string): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return false
    }
    return this.cancelled.has(pageId)
  }
}
