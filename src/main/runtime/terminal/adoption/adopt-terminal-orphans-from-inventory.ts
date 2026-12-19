import { shownTerminalHandle } from '../../session-lifecycle/projection/mobile-terminal-ready-pty'
import { focusedWorkspaceFirst } from '../wait/active-worktree-context-fallback'
import type { RuntimeMobileSessionProjectionHost } from '../../session-lifecycle/projection/runtime-mobile-session-projection-contract'
import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import { recordPtySurface } from '../surface/pty-recorded-surface-topology'
import { resolveStructuredWorkerAuthority } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { OrcaRuntimeWithSubscribeToTerminalResize } from '../layout/terminal-resize-listeners'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeMobileSessionClientTab,
  RuntimeMobileSessionTerminalClientTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeTerminalOrphanAdoptionRequest,
  RuntimeTerminalOrphanAdoptionResult
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { PtyControllerInventory } from '../lifecycle/runtime-pty-controller-contract'
import { resolveTerminalSessionWorktreeId } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { adoptRuntimeTerminalOrphansFromInventory } from './runtime-terminal-orphan-adoption'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { getLatestPtyTitle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'

export abstract class OrcaRuntimeWithAdoptTerminalOrphansFromInventory extends OrcaRuntimeWithSubscribeToTerminalResize {
  protected abstract getMobileSessionProjectionHost(): RuntimeMobileSessionProjectionHost

  protected abstract issueHandle(
    leaf: RuntimeLeafRecord,
    context?: TerminalIdentityReadContext
  ): string

  protected abstract getPaneKeyForTerminalHandle(
    handle: string,
    context?: TerminalIdentityReadContext
  ): string | null

  abstract assertGraphReady(): void
  protected abstract sleptAgentPaneForHandle(
    handle: string
  ): { paneKey: string; worktreeId: string } | null

  protected async adoptTerminalOrphansFromInventoryUnderMutation(
    request: RuntimeTerminalOrphanAdoptionRequest,
    workspace: TerminalWorkspaceLaunchScope,
    inventory: PtyControllerInventory,
    claimant: 'client' | 'host' = 'host'
  ): Promise<RuntimeTerminalOrphanAdoptionResult> {
    const store = this.store
    if (!store?.setWorkspaceSession || (!store.flushPendingOrThrowAsync && !store.flushOrThrow)) {
      throw new Error('workspace_session_unavailable')
    }
    const readSession = () => {
      const session = this.getWorkspaceSessionForWorktree(workspace.id)
      if (!session) {
        throw new Error('workspace_session_unavailable')
      }
      const sessionWorktreeId = resolveTerminalSessionWorktreeId(session, workspace.id)
      if (!sessionWorktreeId) {
        throw new Error('terminal_orphan_competing_owner')
      }
      return {
        session,
        sessionWorktreeId,
        currentRevision: this.getTerminalTopologyRevision(workspace.id)
      }
    }
    readSession()
    const runDurableMutation = store.runDurableMutation?.bind(store)
    const worktreeConnectionId = workspace.connectionId
    let worktreeWslDistro: string | null = null
    if (!worktreeConnectionId && workspace.repo) {
      try {
        worktreeWslDistro =
          getLocalProjectWorktreeGitOptions(this.requireStore(), workspace.repo).wslDistro ?? null
      } catch {
        throw new Error('terminal_orphan_owner_mismatch')
      }
    }
    return adoptRuntimeTerminalOrphansFromInventory({
      hostId: this.workspaceSessions.getHostId(workspace.id),
      request,
      workspace,
      inventory,
      repoId: getRepoIdFromWorktreeId(workspace.id),
      worktreeWslDistro,
      ports: {
        readSession,
        getPty: (handle) => this.getLivePtyForHandle(handle)?.pty ?? null,
        paneOf: (pty) => this.paneOfPty(pty),
        getLeaves: (ptyId) => this.getLeavesForPty(ptyId),
        getLeaf: (tabId, leafId) => this.leaves.get(this.getLeafKey(tabId, leafId)),
        getDisplayTitle: (pty) => getLatestPtyTitle(this.getPtyDisplayRecord(pty)),
        replayPersistedSurface: (pty) => {
          recordPtySurface(this.terminalIdentity, pty)
          if (claimant === 'client') {
            this.restoreClientSessionOwnership(pty)
          }
        },
        recordAdoptedSurface: (pty) => {
          recordPtySurface(this.terminalIdentity, pty)
          if (claimant === 'client') {
            this.restoreClientSessionOwnership(pty)
          }
          this.followExportedPaneKeys()
        },
        getMobileSnapshots: () => this.mobileSessionTabsByWorktree.values(),
        getSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
        setSession: (worktreeId, next) => this.setWorkspaceSessionForWorktree(worktreeId, next),
        ...(runDurableMutation ? { runDurableMutation } : {}),
        flushSession: () => this.flushWorkspaceSessionOrThrowAsync(),
        hydrateSession: (worktreeId) => {
          this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
            force: true,
            allowAttachedWindow: true,
            onlyRuntimeOwnedTerminals: true
          })
          this.restoreLivePairedRendererSessionOwnedMobileTerminals(worktreeId, { notify: false })
        },
        notifySessionChanged: (worktreeId) => this.notifyMobileSessionTabsChanged(worktreeId),
        getSnapshot: async (worktreeId) => await this.getTerminalOrphanAdoptionSnapshot(worktreeId)
      }
    })
  }

  // A host restart forgets which windowless terminals a client's session owns, leaving a saved pane no publisher lists.
  private restoreClientSessionOwnership(pty: RuntimePtyWorktreeRecord): void {
    // A window still loading shows no leaves yet, so their absence proves nothing about its own panes.
    const windowMayShowPane = this.hasAuthoritativeWindow() && this.graphStatus !== 'ready'
    if (windowMayShowPane || this.getLeavesForPty(pty.ptyId).length > 0) {
      return
    }
    pty.runtimeSessionOwned = true
    this.setPairedRendererSessionOwnership(pty.ptyId, true)
  }

  protected async getTerminalOrphanAdoptionSnapshot(
    worktreeId: string
  ): Promise<RuntimeMobileSessionTabsResult> {
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
      allowAttachedWindow: true,
      onlyRuntimeOwnedTerminals: true
    })
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    this.restoreLivePairedRendererSessionOwnedMobileTerminals(worktreeId)
    return await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
      includeAgentSenders: false
    })
  }

  // The terminal tab a window shows in the worktree. With none named, look in the focused
  // workspace first, since a call that names no workspace lands there, then in any other.
  private async findShownTerminal(worktreeId: string | null): Promise<string | null> {
    const snapshots = worktreeId
      ? [
          await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
            includeAgentSenders: false
          })
        ]
      : focusedWorkspaceFirst(
          await this.listAllMobileSessionTabs(undefined, { includeAgentSenders: false }),
          this.store?.getWorkspaceSession?.()
        )
    for (const snapshot of snapshots) {
      const shown = snapshot.tabs.find(isShownReadyTerminalTab)
      if (shown) {
        return shown.terminal
      }
    }
    return null
  }

  // Omitted --terminal follows the current worktree's active terminal, like browser active-tab resolution.
  async resolveActiveTerminal(
    worktreeSelector?: string,
    options: { requireUnambiguous?: boolean } = {}
  ): Promise<string> {
    const targetWorktreeId = worktreeSelector
      ? (await this.resolveWorkspaceSelector(worktreeSelector)).id
      : null
    if (this.graphStatus !== 'ready') {
      const shown = await this.findShownTerminal(targetWorktreeId)
      // Active-tab focus cannot establish the caller's identity.
      if (shown && !options.requireUnambiguous) {
        return shown
      }
      const listed = await this.listTerminals(worktreeSelector, undefined, {
        includeVisualLayouts: false
      })
      // Multiple terminals make any identity claim an arbitrary guess.
      if (options.requireUnambiguous && listed.terminals.length > 1) {
        throw new Error('no_active_terminal')
      }
      const first = listed.terminals[0]?.handle
      if (first) {
        return first
      }
      throw new Error('no_active_terminal')
    }
    this.assertGraphReady()

    // Why: every terminal tab has an activeLeafId, so the tab loop alone picks the leftmost tab.
    // A call naming no worktree (a cwd outside every workspace, a paired host) looks in the
    // focused workspace first, as findShownTerminal does.
    if (!options.requireUnambiguous) {
      const published = targetWorktreeId
        ? [this.mobileSessionTabsByWorktree.get(targetWorktreeId)]
        : focusedWorkspaceFirst(
            this.mobileSessionTabsByWorktree.values(),
            this.store?.getWorkspaceSession?.()
          )
      for (const snapshot of published) {
        const shown =
          snapshot && shownTerminalHandle(snapshot, this.getMobileSessionProjectionHost())
        if (shown) {
          return shown
        }
      }
    }

    // Prefer last-focused panes only outside identity claims.
    for (const tab of options.requireUnambiguous ? [] : this.tabs.values()) {
      if (targetWorktreeId && tab.worktreeId !== targetWorktreeId) {
        continue
      }
      if (!tab.activeLeafId) {
        continue
      }
      const leafKey = this.getLeafKey(tab.tabId, tab.activeLeafId)
      const leaf = this.leaves.get(leafKey)
      if (leaf) {
        return this.issueHandle(leaf)
      }
    }

    // An arbitrary identity guess can attribute worker_done to a sibling and settle its tokenless dispatch.
    // Worker children carry ORCA_TERMINAL_HANDLE; ordinary structured chats instead use ORCA_STRUCTURED_SESSION so the CLI refuses guesses even with one pane.
    const candidates: RuntimeLeafRecord[] = []
    for (const leaf of this.leaves.values()) {
      if (targetWorktreeId && leaf.worktreeId !== targetWorktreeId) {
        continue
      }
      if (!options.requireUnambiguous) {
        return this.issueHandle(leaf)
      }
      candidates.push(leaf)
      if (candidates.length > 1) {
        break
      }
    }
    if (candidates.length === 1) {
      return this.issueHandle(candidates[0]!)
    }

    throw new Error('no_active_terminal')
  }

  // Dispatch uses remint-stable pane keys; unresolved handles return null so best-effort dispatch can proceed.
  getTerminalPaneKey(handle: string, context?: TerminalIdentityReadContext): string | null {
    return (
      resolveStructuredWorkerAuthority(
        handle,
        this.getOrchestrationDbIfAvailable?.() ?? null,
        context?.structured
      )?.identity.paneKey ??
      this.getPaneKeyForTerminalHandle(handle, context) ??
      this.getOrchestrationCompatibilitySshTerminal(handle, context)?.paneKey ??
      null
    )
  }

  getLiveTerminalPaneKey(handle: string, context?: TerminalIdentityReadContext): string | null {
    const structured = resolveStructuredWorkerAuthority(
      handle,
      this.getOrchestrationDbIfAvailable?.() ?? null
    )
    if (structured) {
      // Runtime-owned structured workers accept direct mail even at rest; sending starts their agent.
      return structured.identity.paneKey
    }
    // An Agent-slept terminal keeps its pane mailbox: delivery wakes it in place.
    const slept = this.sleptAgentPaneForHandle(handle)
    if (slept) {
      return slept.paneKey
    }
    const runtimePty = this.getLivePtyForHandle(handle, context)
    if (runtimePty) {
      return runtimePty.pty.connected
        ? (context ? context.paneOf(runtimePty.pty) : this.paneOfPty(runtimePty.pty)).paneKey
        : null
    }
    try {
      const leaf = this.resolveLiveLeafForHandle(handle, context)
      if (!leaf?.ptyId) {
        return this.getOrchestrationCompatibilitySshTerminal(handle, context)?.paneKey ?? null
      }
      const pty = this.ptysById.get(leaf.ptyId)
      return pty?.connected === false ? null : this.getPaneKeyForTerminalHandle(handle, context)
    } catch {
      return null
    }
  }

  // Retained handles keep earned death certificates readable after liveness-gated lookups become stale.
  getTerminalLivenessVerdict(handle: string): PtyLivenessVerdict | null {
    const record = this.getLivePtyForHandle(handle)?.record ?? this.handles.get(handle)
    return record?.ptyId ? this.getPtyLivenessVerdict(record.ptyId) : null
  }

  /** The hook store's verdict on the agent in this terminal, keeping exits proven since `exitedSince`. */
  checkTerminalAgentPresence(
    handle: string,
    exitedSince: number
  ): Promise<'live' | 'unverifiable' | 'exited' | null> {
    const ptyId = (this.getLivePtyForHandle(handle)?.record ?? this.handles.get(handle))?.ptyId
    return ptyId ? this.recheckHookAgentPresenceForPty(ptyId, exitedSince) : Promise.resolve(null)
  }

  /** A worker now owns this terminal; drop any agent exit the hook store proved before it. */
  forgetTerminalAgentExit(handle: string): void {
    const ptyId = (this.getLivePtyForHandle(handle)?.record ?? this.handles.get(handle))?.ptyId
    if (ptyId) {
      this.forgetHookAgentExitFn?.(this.collectAgentStatusPaneKeysForPty(ptyId))
    }
  }
}

function isShownReadyTerminalTab(
  tab: RuntimeMobileSessionClientTab
): tab is Extract<RuntimeMobileSessionTerminalClientTab, { status: 'ready' }> {
  return tab.type === 'terminal' && tab.isActive && tab.status === 'ready'
}
