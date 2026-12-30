import type {
  RuntimeTerminalClose,
  TerminalCloseClaim
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalPaneCloseTarget } from '#shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { closeMainOwnedPaneByHandle } from '../../session-tabs/layout/main-handle-close'
import type { ExplicitTabClose } from '../../session-tabs/terminal-retirement/explicit-tab-close'
import {
  NO_STOP,
  type ExplicitClosePtyStops
} from '../../session-tabs/terminal-retirement/explicit-terminal-close-pty-stops'
import { closePairedHostLeafFirst } from '../../session-tabs/terminal-retirement/paired-host-terminal-close'
import type { PtyTabCloseSurfaces } from '../../session-tabs/terminal-retirement/pty-tab-close-surfaces'
import type { LivePtyHandle } from '../../terminal/identity/terminal-handle-records'
import type {
  RuntimeLeafRecord,
  RuntimePtyTabCloseAuthority,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import type { HeadlessTabClose } from './headless-tab-close'
import { mainHandleCloseHost } from './main-handle-close-wiring'
import type { SavedTerminalClose } from './saved-terminal-close'
import type { SessionTabClosingDeps } from './session-tab-closing-contract'
import type { TerminalPaneClose } from './terminal-pane-close'

type HostTabClose = Parameters<ExplicitTabClose['closeHostTabAndStop']>[0]

/** Where a live terminal shows, read before its stop can change it. */
type ShownTerminal = {
  readonly handle: string
  readonly pty: RuntimePtyWorktreeRecord
  /** The list its tab is in: a teammate's own workspace for theirs. */
  readonly list: string
  readonly tabId: string
  /** Null when nothing names its pane, so it cannot authorize closing any tab layout. */
  readonly pane: TerminalPaneCloseTarget | null
  /** The listed row it shows in. */
  readonly surface: HostSurface | null
  /** Its record names a tab, rather than one made up from its id. */
  readonly tabIsRecorded: boolean
  /** It is its tab's last pane. */
  readonly closesTab: boolean
  /** Set when the close still names the process and pane its caller saw. */
  readonly authority: RuntimePtyTabCloseAuthority | null
}
type HostSurface = NonNullable<ReturnType<PtyTabCloseSurfaces['resolve']>>['surface']

/** Closes a terminal, or the tab around it, that the caller names by handle. */
export class TerminalHandleClose {
  constructor(
    private readonly deps: Pick<
      SessionTabClosingDeps,
      | 'mainSurfaces'
      | 'window'
      | 'host'
      | 'orchestration'
      | 'records'
      | 'ptyHost'
      | 'sessions'
      | 'layout'
      | 'tabs'
      | 'workers'
    >,
    private readonly ptySurfaces: PtyTabCloseSurfaces,
    private readonly stops: ExplicitClosePtyStops,
    private readonly tabCloses: ExplicitTabClose,
    private readonly closes: {
      readonly saved: SavedTerminalClose
      readonly panes: TerminalPaneClose
      readonly headless: HeadlessTabClose
    }
  ) {}

  async closeTerminal(handle: string): Promise<RuntimeTerminalClose> {
    const { window, orchestration, records, tabs } = this.deps
    const { stops, tabCloses } = this
    const { panes, headless } = this.closes
    const mainClose = await closeMainOwnedPaneByHandle(
      mainHandleCloseHost(this.deps, stops, handle),
      handle,
      false
    )
    if (mainClose) {
      orchestration.claudeAgentTeams.removeTeamForLeaderHandle(handle)
      return mainClose
    }
    const live = records.getLivePtyForHandle(handle)
    orchestration.claudeAgentTeams.removeTeamForLeaderHandle(handle)

    if (live) {
      const shown = this.locate(handle, live)
      const { list, tabId, pane } = shown
      const { ptyId } = shown.pty
      const hostTabClose = this.hostTabCloseOf(shown)
      if (hostTabClose) {
        return tabCloses.closeHostTabAndStop(hostTabClose)
      }
      if (this.showsInWindowOnly(shown)) {
        const ptyIds = tabs.getPtyIdsForExplicitTabClose(list, tabId)
        const owed = stops.captureOwed(ptyIds)
        let tabClosed = true
        try {
          await tabCloses.closeWindowTab(tabId, list)
        } catch (error) {
          // The tab went away concurrently; fall through and close the PTY alone.
          if (!isError(error, 'tab_not_found')) {
            return stops.stopOwedThenRethrow(error, { worktreeId: list, tabId }, owed, ptyId)
          }
          tabClosed = false
        }
        if (tabClosed) {
          return stops.describe(handle, tabId, ptyId, await stops.stop(ptyIds, ptyId, owed))
        }
      }
      const stillCurrent = pane && !shown.closesTab ? panes.capturePane(list, pane) : undefined
      const stop = await stops.stop([ptyId], ptyId)
      if (!shown.closesTab) {
        // Commit this pane's removal explicitly; unconfirmed stop never authorizes closing live siblings.
        if (pane) {
          await panes.close(list, pane, stillCurrent).catch(keepStopReceipt)
        }
      } else if (shown.surface) {
        // Paired viewers retain ended streams until HUB removal; use durable host close instead of viewer-local exit handling.
        try {
          await tabCloses.closeHostTab(`id:${list}`, tabId, {
            localPtyTeardownOwnedExternally: true
          })
        } catch (error) {
          // The PTY is already dead; its exit may have retired the durable tab, but the renderer copy remains.
          if (!isError(error, 'workspace_session_unavailable', 'tab_not_found')) {
            throw error
          }
          headless.tellWindow(shown.pty, tabId)
        }
      } else {
        headless.tellWindow(shown.pty, tabId)
      }
      return stops.describe(handle, tabId, ptyId, stop)
    }

    window.graphAuthority.assertReady()
    const { leaf } = records.getLiveLeafForHandle(handle)
    // The live record: what it is bound to can change while its host answers.
    const pane = { kind: 'pane' as const, tabId: leaf.tabId, leafId: leaf.leafId }
    const isLastPane = () => panes.resolveTarget(leaf.worktreeId, pane) === 'last-pane'
    const stillCurrent = panes.capturePane(leaf.worktreeId, pane)
    const hostClose = await this.closeOnPairedHost(handle, leaf, 'terminal.close', isLastPane())
    if (hostClose && (!hostClose.stillBound || !stillCurrent())) {
      return { handle, tabId: leaf.tabId, ...hostClose.close }
    }
    if (!hostClose && !stillCurrent()) {
      throw new Error('terminal_pane_owner_changed')
    }
    if (isLastPane()) {
      if (!hostClose && leaf.ptyId) {
        return tabCloses.closeWindowTabAndStop(handle, leaf, leaf.ptyId)
      }
      await tabCloses.closeWindowTab(leaf.tabId, leaf.worktreeId)
      return { handle, tabId: leaf.tabId, ptyKilled: false, ...hostClose?.close }
    }
    if (hostClose) {
      await panes.close(leaf.worktreeId, pane, stillCurrent).catch(keepStopReceipt)
      return { handle, tabId: leaf.tabId, ...hostClose.close }
    }
    const { ptyId } = leaf
    const stop = ptyId ? await stops.stop([ptyId], ptyId) : NO_STOP
    await panes
      .close(leaf.worktreeId, pane, stillCurrent)
      .catch(ptyId ? keepStopReceipt : undefined)
    return stops.describe(handle, leaf.tabId, ptyId ?? null, stop)
  }

  /** Stops a terminal whose close attempt still holds it, atomically with that check. The caller
   *  takes the pane away once told. */
  async stopClaimed(
    handle: string,
    claim: TerminalCloseClaim,
    incarnationId?: string
  ): Promise<RuntimeTerminalClose> {
    const { records } = this.deps
    const pty = records.getLivePtyForHandle(handle)?.pty
    const { tabId, ptyId } = pty
      ? { tabId: records.paneOfPty(pty).tabId ?? '', ptyId: pty.ptyId }
      : records.getLiveLeafForHandle(handle).leaf
    const running = ptyId && records.ptysById.get(ptyId)?.incarnationId
    if (!ptyId || (incarnationId && running && running !== incarnationId)) {
      throw new Error('terminal_handle_stale')
    }
    if (!records.terminalRunFacts.commitClose(ptyId, claim)) {
      return { handle, tabId, ptyKilled: false, refused: true }
    }
    let stopped = false
    try {
      const stop = await this.stops.stop([ptyId], ptyId)
      stopped = stop.stopped
      return this.stops.describe(handle, tabId, ptyId, stop)
    } finally {
      if (!stopped) {
        records.terminalRunFacts.releaseClose(ptyId, claim.id)
      }
    }
  }

  async closeTab(handle: string): Promise<RuntimeTerminalClose> {
    const { window, orchestration, records } = this.deps
    const { claudeAgentTeams } = orchestration
    const mainClose = await closeMainOwnedPaneByHandle(
      mainHandleCloseHost(this.deps, this.stops, handle),
      handle,
      true
    )
    if (mainClose) {
      claudeAgentTeams.removeTeamForLeaderHandle(handle)
      return mainClose
    }
    const live = records.getLivePtyForHandle(handle)
    if (live) {
      const authority = closeAuthorityOf(handle, live)
      const tabId =
        this.ptySurfaces.resolve(authority)?.surface.tab.parentTabId ??
        records.paneOfPty(live.pty).tabId
      if (!tabId) {
        return this.closeTerminal(handle)
      }
      // Handle-addressed CLI/automation close is user intent under lifecycle-echo adjudication.
      const reported = await this.tabCloses.closeHostTabOrStopMissing(
        handle,
        live.pty,
        tabId,
        authority
      )
      claudeAgentTeams.removeTeamForLeaderHandle(handle)
      return reported
    }
    window.graphAuthority.assertReady()
    const { leaf } = records.getLiveLeafForHandle(handle)
    const hostClose = await this.closeOnPairedHost(handle, leaf, 'terminal.closeTab', true)
    if (hostClose && !hostClose.stillBound) {
      return { handle, tabId: leaf.tabId, ...hostClose.close, closeMode: 'tab' }
    }
    const reported = await this.tabCloses.closeLeafTabOrStopMissing(handle, leaf, hostClose)
    claudeAgentTeams.removeTeamForLeaderHandle(handle)
    return reported
  }

  // Capture durable HUB identity before kill: PTY exit may immediately turn a ready SSH publication pending.
  private locate(handle: string, live: LivePtyHandle): ShownTerminal {
    const { records, tabs } = this.deps
    const { pty } = live
    const authority = closeAuthorityOf(handle, live)
    const proven = this.ptySurfaces.resolve(authority)
    const list = records.tabWorkspaceOf(pty)
    const recorded = records.paneOfPty(pty)
    const recordedSurface = recorded.tabId
      ? tabs.mobileTerminalSurfaces.find(list, recorded.tabId)
      : null
    const surface =
      proven?.surface ??
      (recordedSurface && tabs.getMobileTerminalLeafPtyIds(recordedSurface.tab).length === 0
        ? recordedSurface
        : null)
    const tabId = surface?.tab.parentTabId ?? recorded.tabId ?? live.record.tabId
    const leafId = surface?.tab.leafId ?? parsePaneKey(recorded.paneKey ?? '')?.leafId
    const pane = leafId ? { kind: 'pane' as const, tabId, leafId } : null
    return {
      handle,
      pty,
      list,
      tabId,
      pane,
      surface,
      tabIsRecorded: Boolean(recorded.tabId),
      closesTab: pane !== null && this.closes.panes.resolveTarget(list, pane) === 'last-pane',
      authority: proven ? authority : null
    }
  }

  /** How the host closes the tab around its last pane; null when no listed row, or no one able to close it. */
  private hostTabCloseOf(shown: ShownTerminal): HostTabClose | null {
    const { window, records, tabs } = this.deps
    const { handle, pty, list, tabId, authority } = shown
    if (!shown.closesTab || !shown.surface) {
      return null
    }
    const tabClose = { handle, list, tabId, pty }
    if (records.windowTabs.has(tabId)) {
      return window.notifier
        ? {
            ...tabClose,
            ptyIdsToKill: tabs.getPtyIdsForExplicitTabClose(list, tabId),
            closeOptions: { localPtyTeardownOwnedExternally: true }
          }
        : null
    }
    // The window can republish this tab during the close, which then goes through its relay.
    return authority
      ? {
          ...tabClose,
          ptyIdsToKill: [pty.ptyId],
          closeOptions: {
            reason: 'user',
            localPtyTeardownOwnedExternally: true,
            expectedPtyCloseAuthority: authority
          },
          acceptStaleAuthority: true
        }
      : null
  }

  // Headless hosts have no renderer tab to close through the notifier.
  private showsInWindowOnly({ closesTab, surface, tabIsRecorded, tabId }: ShownTerminal): boolean {
    const { window, records } = this.deps
    return (
      closesTab &&
      !surface &&
      tabIsRecorded &&
      records.windowTabs.has(tabId) &&
      window.notifier !== null
    )
  }

  /** null when this machine owns the PTY; see `closePairedHostLeafFirst` otherwise. */
  private closeOnPairedHost(
    handle: string,
    leaf: RuntimeLeafRecord,
    method: 'terminal.close' | 'terminal.closeTab',
    closesTab: boolean
  ): ReturnType<typeof closePairedHostLeafFirst> {
    const { orchestration, records } = this.deps
    return closePairedHostLeafFirst(leaf, method, {
      call: (...call) => orchestration.callOrchestrationWorkerServer(...call),
      isTabPinned: () => closesTab && this.closes.saved.isTabPinned(leaf.worktreeId, leaf.tabId),
      readBoundLeaf: () => records.getLiveLeafForHandle(handle).leaf
    })
  }
}

function closeAuthorityOf(
  handle: string,
  { pty: { ptyId, incarnationId, worktreeId } }: LivePtyHandle
): RuntimePtyTabCloseAuthority {
  return { handle, ptyId, incarnationId, worktreeId }
}

// Reusing a pane prevents layout removal but cannot undo the stop of its original PTY.
function keepStopReceipt(error: unknown): void {
  if (!isError(error, 'terminal_pane_owner_changed')) {
    throw error
  }
}

function isError(error: unknown, ...messages: string[]): boolean {
  return error instanceof Error && messages.includes(error.message)
}
