import { MOBILE_TERMINAL_SURFACE_TIMEOUT_MS } from './terminal-surface-deadlines'
import { isReadyMobileTerminalSurface } from './mobile-terminal-surface-readiness'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionCreateTerminalResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PendingMobileTerminalCreate } from '../../construction/runtime-session-state-types'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PtyPane } from '../surface/pty-pane-query'
import type { RendererTerminalRescue } from '../../session-tabs/restoration/renderer-session-terminal-rescue'
import type { PairedRendererTerminals } from '../../session-tabs/restoration/paired-renderer-terminals'
import type { PtyBackedSessionPublication } from '../../session-tabs/publication/pty-backed-session-publication'
import type { RuntimeMobileSessionTerminalClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'

export type MobileTerminalSurfacesHost = {
  getSnapshot(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  toTabsResult(snapshot: RuntimeMobileSessionTabsSnapshot): RuntimeMobileSessionTabsResult
  getPendingCreate(worktreeId: string, tabId: string): PendingMobileTerminalCreate | undefined
  paneOfPty(pty: RuntimePtyWorktreeRecord): PtyPane
}

type MobileTerminalSurfacesParts = {
  /** Run after each graph sync; a wait adds itself until it settles. */
  graphSyncCallbacks: (() => void)[]
  rescue: RendererTerminalRescue
  pairedRendererTerminals: PairedRendererTerminals
  sessionTabs: PtyBackedSessionPublication
}

/** The terminal rows paired clients see: finds one, waits for one, and publishes one the window has not shown yet. */
export class MobileTerminalSurfaces {
  constructor(
    private readonly host: MobileTerminalSurfacesHost,
    private readonly parts: MobileTerminalSurfacesParts
  ) {}

  waitFor(
    worktreeId: string,
    parentTabId: string,
    options: { timeoutMs?: number; requireReady?: boolean; signal?: AbortSignal } = {}
  ): Promise<RuntimeMobileSessionCreateTerminalResult> {
    const timeoutMs = options.timeoutMs ?? MOBILE_TERMINAL_SURFACE_TIMEOUT_MS
    const existing = this.find(worktreeId, parentTabId, options)
    if (existing) {
      return Promise.resolve(existing)
    }
    if (options.signal?.aborted) {
      return Promise.reject(new Error('client_disconnected'))
    }

    return new Promise<RuntimeMobileSessionCreateTerminalResult>((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        const idx = this.parts.graphSyncCallbacks.indexOf(check)
        if (idx !== -1) {
          this.parts.graphSyncCallbacks.splice(idx, 1)
        }
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error('Timed out waiting for terminal surface after creation'))
      }, timeoutMs)
      // Why: a dead client connection cancels the wait immediately instead of running down the timeout into rollback (#7718).
      const onAbort = (): void => {
        cleanup()
        reject(new Error('client_disconnected'))
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })

      const check = (): void => {
        const next = this.find(worktreeId, parentTabId, options)
        if (!next) {
          return
        }
        cleanup()
        resolve(next)
      }
      this.parts.graphSyncCallbacks.push(check)
      check()
    })
  }

  find(
    worktreeId: string,
    parentTabId: string,
    options: { requireReady?: boolean } = {}
  ): RuntimeMobileSessionCreateTerminalResult | null {
    const snapshot = this.host.getSnapshot(worktreeId)
    if (!snapshot) {
      return null
    }
    const result = this.host.toTabsResult(snapshot)
    const tab = result.tabs.find(
      (candidate) => candidate.type === 'terminal' && candidate.parentTabId === parentTabId
    )
    if (!tab || tab.type !== 'terminal') {
      return null
    }
    const surface = {
      tab,
      publicationEpoch: result.publicationEpoch,
      snapshotVersion: result.snapshotVersion
    }
    if (options.requireReady === true && !isReadyMobileTerminalSurface(surface)) {
      return null
    }
    return surface
  }

  findForPty(worktreeId: string, ptyId: string): RuntimeMobileSessionCreateTerminalResult | null {
    const snapshot = this.host.getSnapshot(worktreeId)
    if (!snapshot) {
      return null
    }
    const result = this.host.toTabsResult(snapshot)
    const tabs = result.tabs.filter(
      (candidate): candidate is RuntimeMobileSessionTerminalClientTab =>
        candidate.type === 'terminal' &&
        (candidate.ptyId === ptyId ||
          candidate.parentLayout?.ptyIdsByLeafId?.[candidate.leafId] === ptyId)
    )
    if (tabs.length === 0 || new Set(tabs.map((tab) => tab.parentTabId)).size !== 1) {
      return null
    }
    return {
      tab: tabs[0]!,
      publicationEpoch: result.publicationEpoch,
      snapshotVersion: result.snapshotVersion
    }
  }

  // Publish live-backed pending creates in main so graph-sync stalls cannot destroy sessions (#7587).
  publishPending(
    worktreeId: string,
    tabId: string
  ): RuntimeMobileSessionCreateTerminalResult | null {
    const pending = this.host.getPendingCreate(worktreeId, tabId)
    if (!pending) {
      return null
    }
    const existing = this.find(worktreeId, tabId)
    const pty = this.parts.rescue.findRegisteredPty(worktreeId, tabId)
    if (pty) {
      pty.runtimeSessionOwned = true
      if (pending.paired) {
        this.parts.pairedRendererTerminals.setOwned(pty.ptyId, true)
      }
    }
    if (
      existing &&
      isReadyMobileTerminalSurface(existing) &&
      (pending.viewMode === undefined || existing.tab.viewMode === pending.viewMode)
    ) {
      // Why: the renderer's ready publication already landed with the intended mode; only a pending shell needs the main-side rescue.
      return existing
    }
    const leafId = pty ? parsePaneKey(this.host.paneOfPty(pty).paneKey ?? '')?.leafId : undefined
    if (!pty || !leafId) {
      return existing
    }
    this.parts.sessionTabs.publish(worktreeId, pty, {
      tabId,
      leafId,
      title: null,
      activate: pending.activate,
      selectIfNoActiveTab: pending.selectIfNoActiveTab,
      ...(pending.viewMode ? { viewMode: pending.viewMode } : {})
    })
    // Main-side publication must wake graph callbacks too or pending waits miss the new surface.
    for (const cb of Array.from(this.parts.graphSyncCallbacks)) {
      cb()
    }
    return this.find(worktreeId, tabId)
  }
}
