import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionRetiredTerminalSurface,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSessionTabCloseReason
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import { appendRetiredTerminalSurfaceProofs } from '#shared/workspace-layout/terminal-surfaces/terminal-retirement-proof-ledger'
import { pruneGroupLayout } from '#shared/workspace-session/workspace-session-terminal-tab-close'
import type { WindowTarget } from '../../window-ownership/window-target'
import { retireMobileSessionTabSelection } from '../../session-tabs/layout/mobile-session-tab-selection'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { liveTerminalsOfTab } from './closed-tab-terminal'
import type { SavedTerminalClose } from './saved-terminal-close'
import type { SessionTabClosingDeps } from './session-tab-closing-contract'

export type HeadlessTabCloseOptions = {
  allowMissingPersistedTab?: boolean
  killPtys?: boolean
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
      'window' | 'records' | 'ptyHost' | 'sessions' | 'tabs' | 'tabEdits' | 'host'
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
    const { authorizedPty } = options
    const proofs = this.retirementProofs(worktreeId, asked, parentTabId, authorizedPty)
    const acknowledged = this.saved.captureTabRetirement(worktreeId, parentTabId)
    // Read before main's close drops the closed tab's panes.
    const liveTerminalOf = liveTerminalsOfTab(asked, parentTabId, (row) =>
      tabs.findPtyForMobileTerminalTab(worktreeId, row)
    )
    const equalizeGroups =
      this.deps.host.store?.getSettings?.()?.experimentalEqualizeWorkspaceSplits === true
    const savedPtyIds = await this.saved.close(
      worktreeId,
      { kind: 'tab', tabId: parentTabId },
      {
        allowMissing: options.allowMissingPersistedTab,
        equalizeGroups,
        force: options.force,
        reason: options.reason
      }
    )
    if (!acknowledged().matches) {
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
        this.deps.ptyHost.ptyController?.kill(ptyId)
      }
    }
    tabs.publishSessionTabs(worktreeId, withoutTab(snapshot, parentTabId, proofs, equalizeGroups))
  }

  /** `of`: the workspace (or terminal) whose tabs held it, named before its close removed the tab. */
  tellWindow(of: WindowTarget, parentTabId: string): void {
    const { window, records } = this.deps
    // After main teardown, renderer relay is advisory and cannot block flush or fail the close.
    try {
      window.windowNotifierFor(of)?.closeTerminal(parentTabId, records.tabWorkspaceOf(of))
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
  proofs: RuntimeMobileSessionRetiredTerminalSurface[],
  equalizeGroups: boolean
): RuntimeMobileSessionTabsSnapshot {
  const closedRows = new Set<RuntimeMobileSessionTabsSnapshot['tabs'][number]>(
    rowsOfTab(snapshot, parentTabId)
  )
  const next = retireMobileSessionTabSelection(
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
  if (!equalizeGroups || !next.tabGroupLayout || !next.tabGroups) {
    return next
  }
  const alreadyEmpty = new Set(
    snapshot.tabGroups?.filter((group) => !group.tabOrder.length).map((group) => group.id)
  )
  const tabGroups = next.tabGroups.filter(
    (group) => group.tabOrder.length || alreadyEmpty.has(group.id)
  )
  if (tabGroups.length === next.tabGroups.length) {
    return next
  }
  const remaining = new Set(tabGroups.map((group) => group.id))
  return {
    ...next,
    tabGroups,
    activeGroupId:
      next.activeGroupId && remaining.has(next.activeGroupId)
        ? next.activeGroupId
        : (tabGroups[0]?.id ?? null),
    tabGroupLayout: pruneGroupLayout(next.tabGroupLayout, remaining, true)
  }
}
