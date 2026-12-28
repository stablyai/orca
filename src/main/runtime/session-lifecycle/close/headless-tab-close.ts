import type { TerminalCloseMatch } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionRetiredTerminalSurface,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSessionTabCloseReason
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import { appendRetiredTerminalSurfaceProofs } from '#shared/workspace-layout/terminal-surfaces/terminal-retirement-proof-ledger'
import type { WindowTarget } from '../../window-ownership/window-target'
import { retireMobileSessionTabSelection } from '../../session-tabs/layout/mobile-session-tab-selection'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { liveTerminalsOfTab, type TerminalStop } from './closed-tab-terminal'
import type { SavedTerminalClose } from './saved-terminal-close'
import type { SessionTabClosingDeps } from './session-tab-closing-contract'

export type HeadlessTabCloseOptions = {
  allowMissingPersistedTab?: boolean
  killPtys?: boolean
  stop?: TerminalStop
  /** The terminal whose own handle the close was asked through. */
  authorizedPty?: RuntimePtyWorktreeRecord
  force?: boolean
  reason?: RuntimeSessionTabCloseReason
}

/** Closes a terminal tab no window holds: unsaves it, stops its terminals and unlists its rows. */
export class HeadlessTabClose {
  constructor(
    private readonly deps: Pick<
      SessionTabClosingDeps,
      'window' | 'records' | 'ptyHost' | 'sessions' | 'tabs' | 'tabEdits'
    >,
    private readonly saved: SavedTerminalClose
  ) {}

  async close(
    worktreeId: string,
    asked: RuntimeMobileSessionTabsSnapshot,
    { parentTabId }: RuntimeMobileSessionTerminalTab,
    options: HeadlessTabCloseOptions = {}
  ): Promise<void> {
    const { sessions, tabs } = this.deps
    const { authorizedPty, stop } = options
    const expectedTerminal = stop?.terminal
    const proofs = this.retirementProofs(worktreeId, asked, parentTabId, authorizedPty)
    const acknowledged = this.saved.captureTabRetirement(worktreeId, parentTabId)
    // Read before main's close drops the closed tab's panes.
    const liveTerminalOf = liveTerminalsOfTab(asked, parentTabId, (row) =>
      expectedTerminal && !expectedTerminal.dormant
        ? expectedTerminal.ptyId === null
          ? null
          : (this.deps.records.ptysById.get(expectedTerminal.ptyId) ?? null)
        : tabs.findPtyForMobileTerminalTab(worktreeId, row)
    )
    const savedPtyIds = await this.saved.close(
      worktreeId,
      { kind: 'tab', tabId: parentTabId },
      {
        allowMissing: options.allowMissingPersistedTab,
        force: options.force,
        reason: options.reason
      }
    )
    if ((stop && !stop.canStop()) || !acknowledged(expectedTerminal).matches) {
      throw new Error('terminal_pane_owner_changed')
    }
    // Renderer frames may add other tabs while the durable close is in flight.
    const snapshot = tabs.mobileSessionTabsByWorktree.get(worktreeId) ?? asked
    sessions.sessionPtyOwnership.releaseTab(worktreeId, snapshot, parentTabId)
    if (authorizedPty) {
      authorizedPty.runtimeSessionOwned = false
      tabs.pairedRendererTerminals.setOwned(authorizedPty.ptyId, false)
    }
    const owedStops = this.ptyIdsToStop(
      snapshot,
      parentTabId,
      savedPtyIds,
      (row) => liveTerminalOf(row) ?? this.authorizedPtyOf(row, authorizedPty)
    )
    if (options.killPtys !== false) {
      for (const ptyId of owedStops) {
        if (!expectedTerminal || expectedTerminal.ptyId === ptyId) {
          this.deps.ptyHost.ptyController?.kill(ptyId)
        }
      }
    }
    tabs.publishSessionTabs(worktreeId, withoutTab(snapshot, parentTabId, proofs))
  }

  /** `of`: the workspace (or terminal) whose tabs held it, named before its close removed the tab. */
  tellWindow(of: WindowTarget, parentTabId: string, expectedTerminal?: TerminalCloseMatch): void {
    const { window, records } = this.deps
    // After main teardown, renderer relay is advisory and cannot block flush or fail the close.
    try {
      const notifier = window.windowNotifierFor(of)
      if (expectedTerminal) {
        notifier?.closeTerminal(parentTabId, records.tabWorkspaceOf(of), expectedTerminal)
      } else {
        notifier?.closeTerminal(parentTabId, records.tabWorkspaceOf(of))
      }
    } catch (error) {
      console.warn('[runtime] failed to notify renderer after headless terminal close', {
        parentTabId,
        error
      })
    }
  }

  private retirementProofs(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    parentTabId: string,
    authorizedPty: RuntimePtyWorktreeRecord | undefined
  ): RuntimeMobileSessionRetiredTerminalSurface[] {
    const { sessionRowTerminals } = this.deps.tabEdits
    return rowsOfTab(snapshot, parentTabId).flatMap((row) => {
      const proof = sessionRowTerminals.retirementProofOf(worktreeId, row, authorizedPty)
      return proof ? [proof] : []
    })
  }

  private ptyIdsToStop(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    parentTabId: string,
    savedPtyIds: readonly string[],
    livePtyOf: (row: RuntimeMobileSessionTerminalTab) => RuntimePtyWorktreeRecord | null
  ): Set<string> {
    // Persisted local provider ids may be reused after restart; only dormant SSH relay ids remain exact stop authority.
    const ptyIds = new Set(savedPtyIds.filter((ptyId) => parseAppSshPtyId(ptyId)))
    for (const row of rowsOfTab(snapshot, parentTabId)) {
      const livePty = livePtyOf(row)
      const ptyId = livePty?.ptyId ?? row.ptyId
      const shownInOtherTab = snapshot.tabs.some(
        (other) =>
          other.type === 'terminal' && other.parentTabId !== parentTabId && other.ptyId === ptyId
      )
      if (ptyId && !shownInOtherTab && (livePty || parseAppSshPtyId(ptyId))) {
        // Include live serve bindings from the authoritative snapshot before their debounced durable write, or split close leaks processes.
        ptyIds.add(ptyId)
      }
    }
    return ptyIds
  }

  private authorizedPtyOf(
    row: RuntimeMobileSessionTerminalTab,
    pty: RuntimePtyWorktreeRecord | undefined
  ): RuntimePtyWorktreeRecord | null {
    return pty && this.deps.tabs.getMobileTerminalLeafPtyIds(row).includes(pty.ptyId) ? pty : null
  }
}

function rowsOfTab(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  parentTabId: string
): RuntimeMobileSessionTerminalTab[] {
  return snapshot.tabs.filter(
    (row): row is RuntimeMobileSessionTerminalTab =>
      row.type === 'terminal' && row.parentTabId === parentTabId
  )
}

/** Close is no handover: it keeps the publisher epoch, or clients fence the renderer's next frame. */
function withoutTab(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  parentTabId: string,
  proofs: RuntimeMobileSessionRetiredTerminalSurface[]
): RuntimeMobileSessionTabsSnapshot {
  const closedRows = new Set<RuntimeMobileSessionTabsSnapshot['tabs'][number]>(
    rowsOfTab(snapshot, parentTabId)
  )
  return retireMobileSessionTabSelection(
    {
      ...snapshot,
      snapshotVersion: snapshot.snapshotVersion + 1,
      ...(proofs.length > 0
        ? {
            retiredTerminalSurfaces: appendRetiredTerminalSurfaceProofs(
              snapshot.retiredTerminalSurfaces,
              proofs
            )
          }
        : {})
    },
    snapshot.tabs.filter((row) => !closedRows.has(row)),
    new Set([parentTabId, ...[...closedRows].map((row) => row.id)])
  )
}
