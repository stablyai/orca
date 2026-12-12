import { OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs } from './build-headless-mobile-session-browser-tabs'
import { PROCESS_BOUNDARY_GROUND } from '../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { buildFreshShellViewportSequence } from '../../../../shared/terminal/viewport/terminal-fresh-shell-viewport'
import type { PtyHistorySeed } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { RestoredPane } from '../../terminal/recovery/restored-pane-start'
import {
  ParkedScrollbackDeliveryCoordinator,
  resolveParkedScrollbackForPane,
  type ResolvedParkedScrollback
} from '../../terminal/recovery/parked-terminal-scrollback'

export type ParkedScrollbackSpawnSession = {
  readonly spawnSeed: {
    readonly historySeed: PtyHistorySeed
    readonly onHistorySeeded: (seeded: boolean) => void
  }
  readonly finishAfterSpawn: (ptyId: string | null | undefined) => void
  readonly releaseOnFailure: () => void
}

export abstract class OrcaRuntimeWithParkedScrollback extends OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs {
  protected abstract seedHeadlessTerminal(
    ptyId: string,
    data: string,
    size?: { cols: number; rows: number },
    metadata?: { preferProviderIfExisting?: boolean }
  ): void

  abstract isRestoredPaneBoundTo(pane: RestoredPane, ptyId: string): boolean

  private readonly parkedScrollbackDeliveries = new ParkedScrollbackDeliveryCoordinator()

  protected async beginParkedScrollbackSpawn(
    worktreeId: string,
    tab: { parentTabId: string; leafId: string; startupCwd?: string | null }
  ): Promise<ParkedScrollbackSpawnSession | null> {
    const parked = await resolveParkedScrollbackForPane({
      session: this.getWorkspaceSessionForWorktree(worktreeId) ?? undefined,
      worktreeId,
      tabId: tab.parentTabId,
      leafId: tab.leafId,
      hostId: this.getWorkspaceSessionHostIdForWorktree(worktreeId),
      cwd: tab.startupCwd,
      readSnapshot: this.store?.readTerminalScrollbackSnapshotAsync
        ? (ref) => this.store!.readTerminalScrollbackSnapshotAsync!(ref)
        : undefined
    })
    if (!parked) {
      return null
    }
    this.store?.holdParkedScrollbackForDelivery?.(parked.paneKey, parked.snapshotRef)
    let providerSeeded = false
    return {
      spawnSeed: {
        historySeed: { data: parked.data, cols: parked.cols, rows: parked.rows },
        onHistorySeeded: (seeded) => {
          providerSeeded ||= seeded
        }
      },
      finishAfterSpawn: (ptyId) => {
        if (ptyId) {
          this.registerSpawnedParkedScrollback(ptyId, parked, providerSeeded)
        } else {
          this.store?.releaseParkedScrollbackDeliveryHold?.(parked.paneKey)
        }
      },
      releaseOnFailure: () => {
        this.store?.releaseParkedScrollbackDeliveryHold?.(parked.paneKey)
      }
    }
  }

  private registerSpawnedParkedScrollback(
    ptyId: string,
    parked: ResolvedParkedScrollback,
    providerSeeded: boolean
  ): void {
    this.parkedScrollbackDeliveries.registerSpawned(ptyId, parked, providerSeeded)
    if (!providerSeeded) {
      const position = buildFreshShellViewportSequence(parked.rows, process.platform === 'win32')
      this.seedHeadlessTerminal(
        ptyId,
        `${parked.data}${PROCESS_BOUNDARY_GROUND}${position}`,
        { cols: parked.cols, rows: parked.rows },
        { preferProviderIfExisting: true }
      )
    }
  }

  protected releaseParkedScrollbackOnPtyExit(ptyId: string): void {
    const released = this.parkedScrollbackDeliveries.releaseOnPtyExit(ptyId)
    if (
      released &&
      !this.isRestoredPaneBoundTo(
        { worktreeId: released.worktreeId, tabId: released.tabId, leafId: released.leafId },
        ptyId
      )
    ) {
      // Unconfirmed exits keep the parked record and snapshot file intact for the next activation.
      this.store?.releaseParkedScrollbackDeliveryHold?.(released.paneKey)
    }
  }

  /** Attach fallback coldRestore when the provider did not seed parked history, and track delivery to this window. */
  prepareParkedScrollbackForPaneAttach(
    ptyId: string,
    terminal: PtySpawnResult,
    senderId: number
  ): PtySpawnResult {
    return this.parkedScrollbackDeliveries.prepareForAttach(ptyId, terminal, senderId)
  }

  /** Retire a pane's parked scrollback record and snapshot file once the showing window confirms delivery. */
  confirmParkedScrollbackDelivered(paneKey: string, ptyId: string, senderId: number): boolean {
    const delivered = this.parkedScrollbackDeliveries.confirmDelivered(
      paneKey,
      ptyId,
      senderId,
      (entry, boundPtyId) =>
        this.isRestoredPaneBoundTo(
          { worktreeId: entry.worktreeId, tabId: entry.tabId, leafId: entry.leafId },
          boundPtyId
        )
    )
    if (!delivered) {
      return false
    }
    this.store?.retireParkedScrollbackForPane?.({
      worktreeId: delivered.worktreeId,
      tabId: delivered.tabId,
      leafId: delivered.leafId,
      hostId: delivered.hostId
    })
    return true
  }
}
