import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { PtyPane } from '../../terminal/surface/pty-pane-query'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { SSH_PANE_RECOVERY_GRACE_MS } from '../../terminal/recovery/ssh-pane-recovery-window'
import { terminalIsOfTab } from '../close/closed-tab-terminal'
import { EMPTY_EXPIRED_LEASE_TAB_IDS } from './expired-ssh-lease-index'
import type { ExpiredSshPaneLeases } from './expired-ssh-pane-leases'
import { RuntimeOwnedPtyCandidateCache } from './runtime-owned-pty-candidate-cache'
import {
  hasServeOrSshOwnedBinding,
  isServeOrSshOwnedPtyId,
  isSshOwnedPtyId
} from './runtime-owned-pty-id'

export type SessionPtyOwnershipHost = {
  getStartedAt(): number
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  paneOf(pty: RuntimePtyWorktreeRecord): PtyPane
  findPtyForTab(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab
  ): RuntimePtyWorktreeRecord | null
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  isRendererTab(tabId: string): boolean
  setPairedRendererSessionOwnership(ptyId: string, owned: boolean): void
}

/** Which session terminals the runtime owns (serve, SSH or paired sessions) rather than a renderer. */
export class SessionPtyOwnership {
  private readonly candidateCache = new RuntimeOwnedPtyCandidateCache()

  constructor(
    private readonly expiredLeases: ExpiredSshPaneLeases,
    private readonly host: SessionPtyOwnershipHost
  ) {}

  sessionHasCandidate(session: WorkspaceSessionState): boolean {
    return this.candidateCache.hasCandidate(
      session,
      (ptyId) => isServeOrSshOwnedPtyId(ptyId),
      () => this.expiredLeases.collectTabIdsByWorktree()
    )
  }

  worktreeHasCandidate(
    session: WorkspaceSessionState,
    worktreeId: string,
    tabs: WorkspaceSessionState['tabsByWorktree'][string],
    expiredLeaseTabIdsByWorktree?:
      | ReadonlyMap<string, ReadonlySet<string | undefined>>
      | (() => ReadonlyMap<string, ReadonlySet<string | undefined>>)
  ): boolean {
    let recoverableTabIds: ReadonlySet<string | undefined> | undefined
    return tabs.some((tab) => {
      if (isServeOrSshOwnedPtyId(tab.ptyId)) {
        return true
      }
      const leafPtyIds = session.terminalLayoutsByTabId?.[tab.id]?.ptyIdsByLeafId
      if (leafPtyIds && Object.values(leafPtyIds).some((ptyId) => isServeOrSshOwnedPtyId(ptyId))) {
        return true
      }
      // Why: expiry keeps pane coordinates so paired viewers can request a fresh shell.
      if (!recoverableTabIds) {
        const map =
          typeof expiredLeaseTabIdsByWorktree === 'function'
            ? expiredLeaseTabIdsByWorktree()
            : expiredLeaseTabIdsByWorktree
        recoverableTabIds = map
          ? (map.get(worktreeId) ?? EMPTY_EXPIRED_LEASE_TAB_IDS)
          : this.expiredLeases.collectTabIds(worktreeId)
      }
      return recoverableTabIds.has(tab.id)
    })
  }

  // Preserve serve/SSH bindings only with live or persisted evidence; id shape alone can retain dead, de-persisted snapshot rows.
  hasLiveOrPersistedServeOrSshBinding(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab
  ): boolean {
    // Scope to this leaf so a split sibling's live or persisted binding cannot retain a closed pane.
    const boundPtyIds = [tab.ptyId, tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId]].filter(
      (ptyId): ptyId is string => isServeOrSshOwnedPtyId(ptyId)
    )
    const boundSshPtyIds = boundPtyIds.filter((ptyId) => isSshOwnedPtyId(ptyId))
    if (boundPtyIds.length === 0) {
      return this.expiredLeases.hasPane(worktreeId, tab)
    }
    // Exited PTY records remain archived; only connected records prove a live binding.
    if (boundPtyIds.some((ptyId) => this.host.getPty(ptyId)?.connected === true)) {
      return true
    }
    const now = Date.now()
    if (
      boundPtyIds.some((ptyId) => {
        const pty = this.host.getPty(ptyId)
        return (
          pty?.connectionId != null &&
          pty.lastExitCode != null &&
          pty.lastExitCode < 0 &&
          pty.disconnectedAt != null &&
          now - pty.disconnectedAt <= SSH_PANE_RECOVERY_GRACE_MS
        )
      })
    ) {
      // Retain panes briefly when SSH transport exit beats paired-viewer recovery so HUB remains addressable.
      return true
    }
    if (
      now - this.host.getStartedAt() <= SSH_PANE_RECOVERY_GRACE_MS &&
      boundSshPtyIds.some((ptyId) => {
        const pty = this.host.getPty(ptyId)
        return !pty || (!pty.connected && pty.lastExitCode === null)
      })
    ) {
      // After HUB restart, failed reattach may remove persistence before any exit record; keep the pane available for ensure.
      return true
    }
    const session = this.host.getWorkspaceSession(worktreeId)
    if (!session) {
      return false
    }
    const persistedTab = (session.tabsByWorktree?.[worktreeId] ?? []).find(
      (candidate) => candidate.id === tab.parentTabId
    )
    if (!persistedTab) {
      return false
    }
    const persistedPtyIds = new Set(
      [
        persistedTab.ptyId,
        ...Object.values(session.terminalLayoutsByTabId?.[persistedTab.id]?.ptyIdsByLeafId ?? {})
      ].filter((ptyId): ptyId is string => typeof ptyId === 'string')
    )
    return boundPtyIds.some((ptyId) => persistedPtyIds.has(ptyId))
  }

  hasLiveRuntimeSessionBinding(worktreeId: string, tab: RuntimeMobileSessionTerminalTab): boolean {
    const pty = this.host.findPtyForTab(worktreeId, tab)
    return pty?.connected === true && pty.runtimeSessionOwned
  }

  releaseTab(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    parentTabId: string
  ): void {
    for (const tab of snapshot.tabs) {
      if (tab.type !== 'terminal' || tab.parentTabId !== parentTabId) {
        continue
      }
      const ptyIds = [tab.ptyId, ...Object.values(tab.parentLayout?.ptyIdsByLeafId ?? {})].filter(
        (ptyId): ptyId is string => typeof ptyId === 'string'
      )
      for (const ptyId of ptyIds) {
        const pty = this.host.getPty(ptyId)
        if (
          pty?.worktreeId === worktreeId &&
          terminalIsOfTab(this.host.paneOf(pty).tabId, parentTabId)
        ) {
          pty.runtimeSessionOwned = false
          this.host.setPairedRendererSessionOwnership(pty.ptyId, false)
        }
      }
    }
  }

  // Runtime tears down serve/SSH or unadopted headless tabs that would otherwise resurrect.
  // Renderer-listed parents, including local daemon/pending tabs, retain renderer-owned durable close.
  isRuntimeOwnedHeadlessTab(worktreeId: string, tab: RuntimeMobileSessionTerminalTab): boolean {
    if (hasServeOrSshOwnedBinding(tab)) {
      return true
    }
    const pty = this.host.findPtyForTab(worktreeId, tab)
    if (pty && isServeOrSshOwnedPtyId(pty.ptyId)) {
      return true
    }
    return !this.host.isRendererTab(tab.parentTabId)
  }
}
