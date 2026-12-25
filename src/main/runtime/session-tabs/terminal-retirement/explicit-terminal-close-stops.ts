import {
  closePairedHostLeafFirst,
  isTerminalTabPinnedInSession
} from './paired-host-terminal-close'
import type { WorktreePtyHostFence } from '../../workspaces/removal/worktree-pty-host-fence'
import type { RuntimeTerminalClose } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimePtyTabCloseAuthority } from '../../terminal/records/runtime-terminal-state-records'
import { HOST_STATE_PERSON, type TeammateTabListKey } from '../../../bots/team-share/teammate-rules'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type {
  LayoutCommandRunOptions,
  WindowLayoutCommand
} from '../../terminal/layout/runtime-layout-apply'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { CLOSE_NO_LONGER_WANTED, closeMainOwnedPaneByHandle } from '../layout/main-handle-close'
import { ExplicitClosePtyStops, NO_STOP } from './explicit-terminal-close-pty-stops'
import { ExplicitTabClose } from './explicit-tab-close'
import type { OrcaRuntimeWithClosedTabReopen } from '../reopen/closed-tab-reopen-runtime'
import { OrcaRuntimeWithMobileTerminals } from '../../terminal/launch/mobile-terminals-runtime'

export abstract class OrcaRuntimeWithStopExplicitlyClosedTabPtys extends OrcaRuntimeWithMobileTerminals {
  abstract applyLayoutCommand(
    command: WindowLayoutCommand,
    run?: Pick<LayoutCommandRunOptions, 'admit'>
  ): Promise<LayoutApplyReply>
  protected abstract refreshPtyWorktreeRecordsFromController(
    resolvedWorktrees: ResolvedWorktree[],
    targetWorktreeId?: string | null,
    deadline?: number
  ): Promise<Set<string> | null>
  protected abstract getLivePtyIdsForWorktree(
    worktreeId: string,
    list: 'host' | TeammateTabListKey | 'every',
    freshPtyIds?: ReadonlySet<string>,
    hostFence?: WorktreePtyHostFence
  ): Set<string>

  abstract closeMobileSessionTab(
    ...args: Parameters<OrcaRuntimeWithClosedTabReopen['closeMobileSessionTab']>
  ): ReturnType<OrcaRuntimeWithClosedTabReopen['closeMobileSessionTab']>

  protected readonly explicitCloseStops = new ExplicitClosePtyStops({
    getIncarnationId: (ptyId) => this.ptysById.get(ptyId)?.incarnationId,
    getController: () => this.ptyController,
    getLivenessVerdict: (ptyId) => this.getPtyLivenessVerdict(ptyId),
    markStopRequested: (...request) => this.markPtyStopRequested(...request),
    markUnverifiable: (ptyId, reason) => this.markPtyLivenessUnverifiable(ptyId, reason),
    isTabPinned: (...tab) => this.isTabPinnedInAnySession(...tab)
  })

  protected readonly explicitTabClose = new ExplicitTabClose(
    {
      closeHostTab: (selector, tabId, options) =>
        this.closeMobileSessionTab(selector, tabId, { person: HOST_STATE_PERSON, ...options }),
      getNotifier: () => this.notifier,
      windowShowsTab: (tabId) => this.tabs.has(tabId),
      tabWorkspaceOf: (pty) => this.tabWorkspaceOf(pty),
      getPtyIdsOfTab: (...tab) => this.getPtyIdsForExplicitTabClose(...tab),
      getPtyIdsByTab: (worktreeId) => this.tabTerminals.ptyIdsByTab(worktreeId),
      isTabPinned: (...tab) => this.isTabPinnedInAnySession(...tab),
      notifyWindowOfPtyClose: (pty, tabId) => this.notifyRendererOfHeadlessTerminalClose(pty, tabId)
    },
    this.explicitCloseStops
  )

  private isTabPinnedInAnySession(worktreeId: string, tabId: string): boolean {
    return this.getWorkspaceSessionHostIdsForTab(worktreeId, tabId).some((hostId) =>
      isTerminalTabPinnedInSession(this.store?.getWorkspaceSession?.(hostId), { worktreeId, tabId })
    )
  }

  /** null when this machine owns the PTY; see `closePairedHostLeafFirst` otherwise. */
  private closeOnOwningPairedHost(
    handle: string,
    leaf: { worktreeId: string; tabId: string; leafId: string; ptyId: string | null },
    method: 'terminal.close' | 'terminal.closeTab',
    closesTab: boolean
  ): ReturnType<typeof closePairedHostLeafFirst> {
    return closePairedHostLeafFirst(leaf, method, {
      call: (environmentId, hostMethod, params, timeoutMs) =>
        this.callOrchestrationWorkerServer(environmentId, hostMethod, params, timeoutMs),
      isTabPinned: () => closesTab && this.isTabPinnedInAnySession(leaf.worktreeId, leaf.tabId),
      readBoundLeaf: () => this.getLiveLeafForHandle(handle).leaf
    })
  }

  private mainHandleCloseHost(handle: string) {
    return {
      runtime: this,
      livePty: () => this.getLivePtyForHandle(handle)?.pty ?? null,
      liveLeaf: () => this.getLiveLeafForHandle(handle).leaf,
      remoteSessionIdOf: (worktreeId: string, tabId: string) =>
        this.getWorkspaceSessionForWorktree(worktreeId)?.remoteSessionIdsByTabId?.[tabId],
      applyLayoutCommand: (
        ...args: Parameters<OrcaRuntimeWithStopExplicitlyClosedTabPtys['applyLayoutCommand']>
      ) => this.applyLayoutCommand(...args),
      exited: (ptyId: string) => this.getPtyLivenessVerdict(ptyId)?.status === 'exited',
      connectedPtys: () => [...this.ptysById.values()].filter((pty) => pty.connected),
      readInventory: async () => {
        const inventory = await this.workerExitProof.listHostInventory(LOCAL_EXECUTION_HOST_ID)
        // The in-process provider cannot vouch for a saved terminal that a daemon may still run.
        return inventory && !inventory.inProcessOwner ? new Set(inventory.index.keys()) : null
      },
      controllerHasPty: (ptyId: string) => this.ptyController?.hasPty?.(ptyId) === true,
      stop: (ptyIds: string[], addressed: string) =>
        this.explicitCloseStops.stop(ptyIds, addressed),
      describe: (...args: Parameters<ExplicitClosePtyStops['describe']>) =>
        this.explicitCloseStops.describe(...args)
    }
  }

  /** `stillWanted`: asked at a main-owned pane's layout commit; false keeps the pane running. */
  async closeTerminal(
    handle: string,
    options: { stillWanted?: () => boolean } = {}
  ): Promise<RuntimeTerminalClose> {
    const mainClose = await closeMainOwnedPaneByHandle(
      this.mainHandleCloseHost(handle),
      handle,
      false,
      options.stillWanted
    )
    if (mainClose) {
      // A kept pane's leader runs on, so its team stays registered.
      if (mainClose.ptyStopReason !== CLOSE_NO_LONGER_WANTED) {
        this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
      }
      return mainClose
    }

    const pty = this.getLivePtyForHandle(handle)
    this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
    if (pty) {
      const closeAuthority: RuntimePtyTabCloseAuthority = {
        handle,
        ptyId: pty.pty.ptyId,
        incarnationId: pty.pty.incarnationId,
        worktreeId: pty.pty.worktreeId
      }
      const ptyCloseAuthority = this.resolvePtyTabCloseSurfaceAuthority(closeAuthority)
      // Its tabs are its list's: a teammate's own workspace for theirs.
      const list = this.tabWorkspaceOf(pty.pty)
      const recorded = this.paneOfPty(pty.pty)
      const spawnSurface = recorded.tabId
        ? this.mobileTerminalSurfaces.find(list, recorded.tabId)
        : null
      // Capture durable HUB identity before kill: PTY exit may immediately turn a ready SSH publication pending.
      const surface =
        ptyCloseAuthority?.surface ??
        (spawnSurface && this.getMobileTerminalLeafPtyIds(spawnSurface.tab).length === 0
          ? spawnSurface
          : null)
      const tabId = surface?.tab.parentTabId ?? recorded.tabId ?? pty.record.tabId
      const leafId = surface?.tab.leafId ?? parsePaneKey(recorded.paneKey ?? '')?.leafId
      const paneTarget = leafId ? { kind: 'pane' as const, tabId, leafId } : null
      // Without pane identity, a PTY cannot authorize closing any tab layout.
      const closesTab =
        paneTarget !== null && this.resolveTerminalCloseTarget(list, paneTarget) === 'last-pane'
      if (closesTab && surface && this.tabs.has(tabId) && this.notifier?.closeTerminalTab) {
        return this.explicitTabClose.closeHostTabAndStop({
          handle,
          list,
          tabId,
          pty: pty.pty,
          ptyIdsToKill: this.getPtyIdsForExplicitTabClose(list, tabId),
          closeOptions: { localPtyTeardownOwnedExternally: true }
        })
      }
      if (closesTab && surface && ptyCloseAuthority && !this.tabs.has(surface.tab.parentTabId)) {
        // The window can republish this tab during the close, which then goes through its relay.
        return this.explicitTabClose.closeHostTabAndStop({
          handle,
          list,
          tabId,
          pty: pty.pty,
          ptyIdsToKill: [pty.pty.ptyId],
          closeOptions: {
            reason: 'user',
            localPtyTeardownOwnedExternally: true,
            expectedPtyCloseAuthority: closeAuthority
          },
          acceptStaleAuthority: true
        })
      }
      // Headless hosts have no renderer tab to close through the notifier.
      if (
        closesTab &&
        !surface &&
        recorded.tabId &&
        this.tabs.has(tabId) &&
        this.notifier?.closeTerminalTab
      ) {
        const ptyIdsToKill = this.getPtyIdsForExplicitTabClose(list, tabId)
        const owed = this.explicitCloseStops.captureOwed(ptyIdsToKill)
        let tabClosed = true
        try {
          await this.explicitTabClose.closeWindowTab(tabId, list)
        } catch (error) {
          // The tab went away concurrently; fall through and close the PTY alone.
          if (!(error instanceof Error) || error.message !== 'tab_not_found') {
            return this.explicitCloseStops.stopOwedThenRethrow(
              error,
              { worktreeId: list, tabId },
              owed,
              pty.pty.ptyId
            )
          }
          tabClosed = false
        }
        if (tabClosed) {
          const stop = await this.explicitCloseStops.stop(ptyIdsToKill, pty.pty.ptyId, owed)
          return this.explicitCloseStops.describe(handle, tabId, pty.pty.ptyId, stop)
        }
      }
      const stop = await this.explicitCloseStops.stop([pty.pty.ptyId], pty.pty.ptyId)
      if (!closesTab) {
        // Commit this pane's removal explicitly; unconfirmed stop never authorizes closing live siblings.
        if (paneTarget) {
          await this.closeTerminalPane(list, paneTarget)
        }
      } else if (surface) {
        // Paired viewers retain ended streams until HUB removal; use durable host close instead of viewer-local exit handling.
        try {
          await this.explicitTabClose.closeHostTab(`id:${list}`, tabId, {
            localPtyTeardownOwnedExternally: true
          })
        } catch (error) {
          // The PTY is already dead; its exit may have retired the durable tab, but the renderer copy remains.
          if (
            !(error instanceof Error) ||
            (error.message !== 'workspace_session_unavailable' && error.message !== 'tab_not_found')
          ) {
            throw error
          }
          this.notifyRendererOfHeadlessTerminalClose(pty.pty, tabId)
        }
      } else {
        this.notifyRendererOfHeadlessTerminalClose(pty.pty, tabId)
      }
      return this.explicitCloseStops.describe(handle, tabId, pty.pty.ptyId, stop)
    }
    this.graphAuthority.assertReady()
    const { leaf } = this.getLiveLeafForHandle(handle)
    const paneTarget = { kind: 'pane' as const, tabId: leaf.tabId, leafId: leaf.leafId }
    const hostClose = await this.closeOnOwningPairedHost(
      handle,
      leaf,
      'terminal.close',
      this.resolveTerminalCloseTarget(leaf.worktreeId, paneTarget) === 'last-pane'
    )
    if (hostClose && !hostClose.stillBound) {
      return { handle, tabId: leaf.tabId, ...hostClose.close }
    }
    const closesTab = this.resolveTerminalCloseTarget(leaf.worktreeId, paneTarget) === 'last-pane'
    if (closesTab) {
      if (!hostClose && leaf.ptyId) {
        return this.explicitTabClose.closeWindowTabAndStop(handle, leaf, leaf.ptyId)
      }
      await this.explicitTabClose.closeWindowTab(leaf.tabId, leaf.worktreeId)
      if (!this.notifier?.closeTerminalTab) {
        this.notifier?.closeTerminal(leaf.tabId, leaf.worktreeId)
      }
      return { handle, tabId: leaf.tabId, ptyKilled: false, ...hostClose?.close }
    }
    if (hostClose) {
      await this.closeTerminalPane(leaf.worktreeId, paneTarget)
      return { handle, tabId: leaf.tabId, ...hostClose.close }
    }
    const stop = leaf.ptyId ? await this.explicitCloseStops.stop([leaf.ptyId], leaf.ptyId) : NO_STOP
    await this.closeTerminalPane(leaf.worktreeId, paneTarget)
    return this.explicitCloseStops.describe(handle, leaf.tabId, leaf.ptyId ?? null, stop)
  }

  async closeTerminalTab(handle: string): Promise<RuntimeTerminalClose> {
    const mainClose = await closeMainOwnedPaneByHandle(
      this.mainHandleCloseHost(handle),
      handle,
      true
    )
    if (mainClose) {
      // A kept pane's leader runs on, so its team stays registered.
      if (mainClose.ptyStopReason !== CLOSE_NO_LONGER_WANTED) {
        this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
      }
      return mainClose
    }

    const pty = this.getLivePtyForHandle(handle)
    if (pty) {
      const closeAuthority: RuntimePtyTabCloseAuthority = {
        handle,
        ptyId: pty.pty.ptyId,
        incarnationId: pty.pty.incarnationId,
        worktreeId: pty.pty.worktreeId
      }
      const tabId =
        this.resolvePtyTabCloseSurfaceAuthority(closeAuthority)?.surface.tab.parentTabId ??
        this.paneOfPty(pty.pty).tabId
      if (!tabId) {
        return this.closeTerminal(handle)
      }
      // Handle-addressed CLI/automation close is user intent under lifecycle-echo adjudication.
      const reported = await this.explicitTabClose.closeHostTabOrStopMissing(
        handle,
        pty.pty,
        tabId,
        closeAuthority
      )
      this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
      return reported
    }
    this.graphAuthority.assertReady()
    const { leaf } = this.getLiveLeafForHandle(handle)
    const hostClose = await this.closeOnOwningPairedHost(handle, leaf, 'terminal.closeTab', true)
    if (hostClose && !hostClose.stillBound) {
      return { handle, tabId: leaf.tabId, ...hostClose.close, closeMode: 'tab' }
    }
    const reported = await this.explicitTabClose.closeLeafTabOrStopMissing(handle, leaf, hostClose)
    this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
    return reported
  }
}
