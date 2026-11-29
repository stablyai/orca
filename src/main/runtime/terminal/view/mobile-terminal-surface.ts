import { OrcaRuntimeWithCreateRuntimeOwnedMobileSessionTerminal } from '../launch/mobile-terminal-owned-create'
import type { OrcaRuntimeWithResolveTerminalSplitSourceAuthority } from '../launch/terminal-split-source-authority'
import type { RuntimeMobileSessionCreateTerminalResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalClientTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { MOBILE_TERMINAL_SURFACE_TIMEOUT_MS } from './terminal-surface-deadlines'
import { makePaneKey, parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { resolveTerminalSessionWorktreeId } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import { isHeadlessBuiltPublication } from '../../session-tabs/publication/mobile-session-snapshot-equality'
import type {
  RuntimePtyTabCloseAuthority,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'

export abstract class OrcaRuntimeWithWaitForMobileTerminalSurface extends OrcaRuntimeWithCreateRuntimeOwnedMobileSessionTerminal {
  protected abstract resolveTerminalSplitSourceAuthority(
    ...args: Parameters<
      OrcaRuntimeWithResolveTerminalSplitSourceAuthority['resolveTerminalSplitSourceAuthority']
    >
  ): ReturnType<
    OrcaRuntimeWithResolveTerminalSplitSourceAuthority['resolveTerminalSplitSourceAuthority']
  >

  protected waitForMobileTerminalSurface(
    worktreeId: string,
    parentTabId: string,
    options: { timeoutMs?: number; requireReady?: boolean; signal?: AbortSignal } = {}
  ): Promise<RuntimeMobileSessionCreateTerminalResult> {
    const timeoutMs = options.timeoutMs ?? MOBILE_TERMINAL_SURFACE_TIMEOUT_MS
    const existing = this.findMobileTerminalSurface(worktreeId, parentTabId, options)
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
        const idx = this.graphSyncCallbacks.indexOf(check)
        if (idx !== -1) {
          this.graphSyncCallbacks.splice(idx, 1)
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
        const next = this.findMobileTerminalSurface(worktreeId, parentTabId, options)
        if (!next) {
          return
        }
        cleanup()
        resolve(next)
      }
      this.graphSyncCallbacks.push(check)
      check()
    })
  }

  protected findMobileTerminalSurface(
    worktreeId: string,
    parentTabId: string,
    options: { requireReady?: boolean } = {}
  ): RuntimeMobileSessionCreateTerminalResult | null {
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!snapshot) {
      return null
    }
    const result = this.toMobileSessionTabsResult(snapshot)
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
    if (options.requireReady === true && !this.isReadyMobileTerminalSurface(surface)) {
      return null
    }
    return surface
  }

  protected findMobileTerminalSurfaceForPty(
    worktreeId: string,
    ptyId: string
  ): RuntimeMobileSessionCreateTerminalResult | null {
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!snapshot) {
      return null
    }
    const result = this.toMobileSessionTabsResult(snapshot)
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

  protected resolvePtyTabCloseSurfaceAuthority(
    authority: RuntimePtyTabCloseAuthority
  ): { pty: RuntimePtyWorktreeRecord; surface: RuntimeMobileSessionCreateTerminalResult } | null {
    const live = this.getLivePtyForHandle(authority.handle)
    if (
      !live ||
      live.pty.ptyId !== authority.ptyId ||
      live.pty.worktreeId !== authority.worktreeId ||
      live.record.worktreeId !== authority.worktreeId ||
      live.pty.incarnationId !== authority.incarnationId
    ) {
      return null
    }
    const surface = this.findMobileTerminalSurfaceForPty(authority.worktreeId, authority.ptyId)
    if (!surface) {
      return null
    }
    const [hostId] = this.getWorkspaceSessionHostIdsForTab(
      authority.worktreeId,
      surface.tab.parentTabId
    )
    const session = hostId ? (this.store?.getWorkspaceSession?.(hostId) ?? null) : null
    const sessionWorktreeId = session
      ? resolveTerminalSessionWorktreeId(session, authority.worktreeId)
      : null
    const persistedTab = sessionWorktreeId
      ? session?.tabsByWorktree[sessionWorktreeId]?.find(
          (tab) => tab.id === surface.tab.parentTabId
        )
      : undefined
    if (persistedTab && !worktreeIdsEqual(persistedTab.worktreeId, authority.worktreeId)) {
      return null
    }
    const paneKey = makePaneKey(surface.tab.parentTabId, surface.tab.leafId)
    const persistedPtyId =
      session?.terminalLayoutsByTabId?.[surface.tab.parentTabId]?.ptyIdsByLeafId?.[
        surface.tab.leafId
      ] ?? null
    const persistedIncarnationId = session?.terminalPtyIncarnationsByPaneKey?.[paneKey] ?? null
    if (
      (persistedPtyId && persistedPtyId !== authority.ptyId) ||
      (persistedIncarnationId && persistedIncarnationId !== authority.incarnationId)
    ) {
      return null
    }
    // A host-built row is projected from saved state, so only the exact saved incarnation proves this PTY owns it.
    if (
      session &&
      isHeadlessBuiltPublication(surface.publicationEpoch) &&
      persistedIncarnationId !== authority.incarnationId
    ) {
      return null
    }
    if (
      !this.resolveTerminalSplitSourceAuthority(
        authority.worktreeId,
        surface.tab.parentTabId,
        surface.tab.leafId,
        authority.ptyId
      )
    ) {
      return null
    }
    return { pty: live.pty, surface }
  }

  /** Windowless recovery can reach a PTY before any viewer hydrates its saved tab; only the exact saved incarnation may close that tab. */
  protected resolveSavedTabPtyCloseAuthority(
    authority: RuntimePtyTabCloseAuthority,
    paneKey: string | null
  ): { pty: RuntimePtyWorktreeRecord; surface: RuntimeMobileSessionCreateTerminalResult } | null {
    const session = this.getWorkspaceSessionForWorktree(authority.worktreeId)
    if (
      !paneKey ||
      !authority.incarnationId ||
      session?.terminalPtyIncarnationsByPaneKey?.[paneKey] !== authority.incarnationId
    ) {
      return null
    }
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(authority.worktreeId)
    return this.resolvePtyTabCloseSurfaceAuthority(authority)
  }

  // Publish live-backed pending creates in main so graph-sync stalls cannot destroy sessions (#7587).
  protected ensurePtyBackedMobileSurfaceForRendererTab(
    worktreeId: string,
    tabId: string
  ): RuntimeMobileSessionCreateTerminalResult | null {
    const pending = this.pendingMobileTerminalCreatesByKey.get(`${worktreeId}::${tabId}`)
    if (!pending) {
      return null
    }
    const existing = this.findMobileTerminalSurface(worktreeId, tabId)
    const pty = this.findLiveRegisteredPtyForRendererTab(worktreeId, tabId)
    if (pty) {
      pty.runtimeSessionOwned = true
      if (pending.paired) {
        this.setPairedRendererSessionOwnership(pty.ptyId, true)
      }
    }
    if (
      existing &&
      this.isReadyMobileTerminalSurface(existing) &&
      (pending.viewMode === undefined || existing.tab.viewMode === pending.viewMode)
    ) {
      // Why: the renderer's ready publication already landed with the intended mode; only a pending shell needs the main-side rescue.
      return existing
    }
    const leafId = pty ? parsePaneKey(this.paneOfPty(pty).paneKey ?? '')?.leafId : undefined
    if (!pty || !leafId) {
      return existing
    }
    this.publishPtyBackedMobileSessionTerminal(worktreeId, pty, {
      tabId,
      leafId,
      title: null,
      activate: pending.activate,
      selectIfNoActiveTab: pending.selectIfNoActiveTab,
      ...(pending.viewMode ? { viewMode: pending.viewMode } : {})
    })
    // Main-side publication must wake graph callbacks too or pending waits miss the new surface.
    for (const cb of Array.from(this.graphSyncCallbacks)) {
      cb()
    }
    return this.findMobileTerminalSurface(worktreeId, tabId)
  }
}
