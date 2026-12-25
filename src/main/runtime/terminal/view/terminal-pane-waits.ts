import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import { callerAwaitedTabs } from './caller-awaited-tabs'
import { splitPanePendingError } from '../launch/terminal-split-retry'
import {
  SPLIT_PANE_APPEAR_TIMEOUT_MS,
  SPLIT_PANE_START_TIMEOUT_MS
} from '../launch/terminal-split-wait-timeout'

export type TerminalPaneWaitHost = {
  getLeaves(): Iterable<RuntimeLeafRecord>
  getLeaf(tabId: string, leafId: string): RuntimeLeafRecord | undefined
  issueHandle(leaf: RuntimeLeafRecord): string
  resolveLeafForHandle(handle: string): { ptyId: string | null } | null
  getHandleRecord(handle: string): { tabId: string; leafId: string } | undefined
}

/** Waits for the window to report a pane's terminal, rechecking at each graph sync. */
export class TerminalPaneWaits {
  constructor(
    private readonly graphSyncCallbacks: (() => void)[],
    private readonly host: TerminalPaneWaitHost
  ) {}

  /** Give panes one deadline to appear and a longer deadline to bind once starting; never infer closure from absence. */
  waitForPaneHandle(
    tabId: string,
    leafId: string,
    timeouts: { appearMs?: number; startMs?: number } = {}
  ): Promise<string> {
    const appearMs = timeouts.appearMs ?? SPLIT_PANE_APPEAR_TIMEOUT_MS
    const startMs = Math.max(appearMs, timeouts.startMs ?? SPLIT_PANE_START_TIMEOUT_MS)
    const listedLeaf = () => this.host.getLeaf(tabId, leafId)
    const tryResolve = (): string | null => {
      const leaf = listedLeaf()
      return leaf?.ptyId !== null && leaf?.ptyId !== undefined ? this.host.issueHandle(leaf) : null
    }

    const existing = tryResolve()
    if (existing) {
      return Promise.resolve(existing)
    }

    return new Promise<string>((resolve, reject) => {
      const stopWatching = (): void => {
        clearTimeout(timer)
        const idx = this.graphSyncCallbacks.indexOf(check)
        if (idx !== -1) {
          this.graphSyncCallbacks.splice(idx, 1)
        }
      }
      // Absence never proves a close: an unbound pane leaves the graph while it remounts.
      const giveUp = (): void => {
        stopWatching()
        reject(splitPanePendingError(tabId, leafId))
      }
      let timer = setTimeout(() => {
        if (listedLeaf()) {
          timer = setTimeout(giveUp, startMs - appearMs)
        } else {
          giveUp()
        }
      }, appearMs)

      const check = (): void => {
        const handle = tryResolve()
        if (handle) {
          stopWatching()
          resolve(handle)
        }
      }
      this.graphSyncCallbacks.push(check)
      check()
    })
  }

  // Wait for pre-spawn subscriptions to gain a PTY so phone-fit can attach instead of ending on bare history.
  waitForPtyId(handle: string, timeoutMs = 10_000, signal?: AbortSignal): Promise<string> {
    const leaf = this.host.resolveLeafForHandle(handle)
    if (leaf?.ptyId) {
      return Promise.resolve(leaf.ptyId)
    }

    // First PTY binding invalidates pre-spawn handles; retain pane coordinates for subsequent lookup.
    const record = this.host.getHandleRecord(handle)
    const savedTabId = record?.tabId ?? null
    const savedLeafId = record?.leafId ?? null

    return new Promise<string>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      let check: () => void = () => {}
      const cleanup = (): void => {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        const idx = this.graphSyncCallbacks.indexOf(check)
        if (idx !== -1) {
          this.graphSyncCallbacks.splice(idx, 1)
        }
        signal?.removeEventListener('abort', onAbort)
      }
      const finish = (ptyId: string): void => {
        cleanup()
        resolve(ptyId)
      }
      const fail = (error: Error): void => {
        cleanup()
        reject(error)
      }
      const onAbort = (): void => {
        fail(new Error('request_aborted'))
      }
      if (signal?.aborted) {
        reject(new Error('request_aborted'))
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => {
        fail(new Error('Timed out waiting for PTY to spawn'))
      }, timeoutMs)

      check = (): void => {
        let ptyId = this.host.resolveLeafForHandle(handle)?.ptyId
        // Fall back to captured coordinates after the pre-spawn handle invalidates.
        if (!ptyId && savedTabId && savedLeafId) {
          const directLeaf = this.host.getLeaf(savedTabId, savedLeafId)
          ptyId = directLeaf?.ptyId ?? null
        }
        if (ptyId) {
          finish(ptyId)
        }
      }
      this.graphSyncCallbacks.push(check)
      check()
    })
  }

  waitForTabHandle(tabId: string, timeoutMs = 10_000): Promise<string> {
    const existing = this.resolveHandleForTab(tabId)
    if (existing) {
      return Promise.resolve(existing)
    }

    callerAwaitedTabs.add(tabId)
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.graphSyncCallbacks.indexOf(check)
        if (idx !== -1) {
          this.graphSyncCallbacks.splice(idx, 1)
        }
        reject(new Error('Timed out waiting for terminal handle after creation'))
      }, timeoutMs)

      const check = (): void => {
        const handle = this.resolveHandleForTab(tabId)
        if (handle) {
          clearTimeout(timer)
          const idx = this.graphSyncCallbacks.indexOf(check)
          if (idx !== -1) {
            this.graphSyncCallbacks.splice(idx, 1)
          }
          resolve(handle)
        }
      }
      this.graphSyncCallbacks.push(check)
      // Recheck after registration: graph sync may have already fired.
      check()
    }).finally(() => callerAwaitedTabs.delete(tabId))
  }

  // Issue handles only after PTY connection; pre-spawn handles invalidate on the next graph sync.
  private resolveHandleForTab(tabId: string): string | null {
    for (const leaf of this.host.getLeaves()) {
      if (leaf.tabId === tabId && leaf.ptyId !== null) {
        return this.host.issueHandle(leaf)
      }
    }
    return null
  }
}
