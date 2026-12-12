import { OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs } from './build-headless-mobile-session-browser-tabs'
import { makePaneKey, parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '../../../../shared/terminal/replay/terminal-scrollback-policy'
import type { PendingParkedScrollbackRecord } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PtyHistorySeed } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { RestoredPane } from '../../terminal/recovery/restored-pane-start'
import {
  applyParkedScrollbackFallbackToAttach,
  hasParkedScrollbackInSession,
  resolveParkedScrollbackForPane,
  type PtyHistorySeedOutcome
} from '../../terminal/recovery/parked-terminal-scrollback'

export type ParkedScrollbackSpawnSession = {
  readonly spawnSeed?: {
    readonly historySeed: PtyHistorySeed
    readonly onHistorySeeded: (outcome: PtyHistorySeedOutcome) => void
  }
  readonly finishAfterSpawn: (ptyId: string | null | undefined) => void
}

export abstract class OrcaRuntimeWithParkedScrollback extends OrcaRuntimeWithBuildHeadlessMobileSessionBrowserTabs {
  protected abstract serializeHeadlessTerminalBuffer(
    ptyId: string,
    opts?: { scrollbackRows?: number; includeEmpty?: boolean }
  ): Promise<{ data: string; cols: number; rows: number; seq?: number } | null>

  abstract isRestoredPaneBoundTo(pane: RestoredPane, ptyId: string): boolean

  /** Senders that received a delivered attach payload for a pending PTY; never stores scrollback bytes. */
  private readonly deliveredSendersByPtyId = new Map<string, Set<number>>()

  protected async beginParkedScrollbackSpawn(
    worktreeId: string,
    tab: { parentTabId: string; leafId: string; startupCwd?: string | null }
  ): Promise<ParkedScrollbackSpawnSession | null> {
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
    const tabId = tab.parentTabId
    const leafId = tab.leafId
    if (!hasParkedScrollbackInSession(session, tabId, leafId)) {
      return null
    }
    const hostId = this.getWorkspaceSessionHostIdForWorktree(worktreeId)
    const paneTarget = { worktreeId, tabId, leafId, hostId }
    // Persist the hold before reading the snapshot file so transient I/O errors or intervening saves cannot prune it.
    this.store?.setPendingParkedScrollbackForPane?.(paneTarget, {})

    const resolved = await resolveParkedScrollbackForPane({
      session,
      tabId,
      leafId,
      cwd: tab.startupCwd,
      readSnapshot: this.store?.readTerminalScrollbackSnapshotAsync
        ? (ref) => this.store!.readTerminalScrollbackSnapshotAsync!(ref)
        : undefined
    })

    if (resolved.kind === 'read-failed') {
      this.store?.setPendingParkedScrollbackForPane?.(paneTarget, { readFailed: true })
      return {
        finishAfterSpawn: (ptyId) => {
          if (!ptyId) {
            return
          }
          const incarnationId = this.ptysById.get(ptyId)?.incarnationId ?? undefined
          this.store?.setPendingParkedScrollbackForPane?.(paneTarget, {
            ptyId,
            ...(incarnationId ? { incarnationId } : {}),
            readFailed: true
          })
        }
      }
    }

    if (resolved.kind === 'none') {
      return null
    }

    let providerAuthoritative = false
    return {
      spawnSeed: {
        historySeed: { data: resolved.data, cols: resolved.cols, rows: resolved.rows },
        onHistorySeeded: (outcome) => {
          providerAuthoritative ||= outcome.seeded || outcome.hasAuthoritativeHistory
        }
      },
      finishAfterSpawn: (ptyId) => {
        if (!ptyId) {
          return
        }
        const incarnationId = this.ptysById.get(ptyId)?.incarnationId ?? undefined
        const record: PendingParkedScrollbackRecord = {
          ptyId,
          ...(incarnationId ? { incarnationId } : {}),
          ...(providerAuthoritative ? { providerSeeded: true } : {})
        }
        this.store?.setPendingParkedScrollbackForPane?.(paneTarget, record)
      }
    }
  }

  protected releaseParkedScrollbackOnPtyExit(ptyId: string): void {
    // Only drop in-RAM sender tracking; the durable pending record stays across exit/restart until delivered or closed.
    this.deliveredSendersByPtyId.delete(ptyId)
  }

  /** Track delivery to the showing window and compose narrow fallback history when the provider did not seed. */
  async prepareParkedScrollbackForPaneAttach(
    pane: RestoredPane,
    terminal: PtySpawnResult,
    senderId: number
  ): Promise<PtySpawnResult> {
    const session = this.getWorkspaceSessionForWorktree(pane.worktreeId)
    const paneKey = makePaneKey(pane.tabId, pane.leafId)
    const pending = session?.pendingParkedScrollbackByPaneKey?.[paneKey]
    if (!pending || pending.readFailed) {
      return terminal
    }
    if (pending.ptyId && pending.ptyId !== terminal.id) {
      return terminal
    }
    let senders = this.deliveredSendersByPtyId.get(terminal.id)
    if (!senders) {
      senders = new Set()
      this.deliveredSendersByPtyId.set(terminal.id, senders)
    }
    senders.add(senderId)
    if (pending.providerSeeded) {
      return terminal
    }
    const headlessSnapshot =
      !terminal.snapshot && !terminal.replay && !terminal.coldRestore
        ? await this.serializeHeadlessTerminalBuffer(terminal.id, {
            scrollbackRows: DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT
          })
        : null
    if (headlessSnapshot && headlessSnapshot.data.length > 0) {
      return applyParkedScrollbackFallbackToAttach(terminal, null, headlessSnapshot)
    }
    const resolved = await resolveParkedScrollbackForPane({
      session,
      tabId: pane.tabId,
      leafId: pane.leafId,
      readSnapshot: this.store?.readTerminalScrollbackSnapshotAsync
        ? (ref) => this.store!.readTerminalScrollbackSnapshotAsync!(ref)
        : undefined
    })
    if (resolved.kind === 'read-failed') {
      const hostId = this.getWorkspaceSessionHostIdForWorktree(pane.worktreeId)
      this.store?.setPendingParkedScrollbackForPane?.(
        { worktreeId: pane.worktreeId, tabId: pane.tabId, leafId: pane.leafId, hostId },
        { ...pending, readFailed: true }
      )
      return terminal
    }
    return applyParkedScrollbackFallbackToAttach(
      terminal,
      resolved.kind === 'ready' ? resolved : null,
      headlessSnapshot
    )
  }

  /** Single post-parse desktop retirement path, called after xterm parses and generation/holder checks pass. */
  confirmParkedScrollbackDelivered(paneKey: string, ptyId: string, senderId: number): boolean {
    if (!this.deliveredSendersByPtyId.get(ptyId)?.has(senderId)) {
      return false
    }
    const retired = this.retirePendingParkedScrollback(paneKey, ptyId, false)
    if (retired) {
      this.deliveredSendersByPtyId.delete(ptyId)
    }
    return retired
  }

  /** Retire durable recovery metadata after a seeded session delivers its initial snapshot to a remote/mobile client. */
  confirmParkedScrollbackDeliveredRemotely(ptyId: string): boolean {
    const pty = this.ptysById.get(ptyId)
    const paneKey = pty ? this.paneOfPty(pty).paneKey : null
    return paneKey ? this.retirePendingParkedScrollback(paneKey, ptyId, true) : false
  }

  private retirePendingParkedScrollback(
    paneKey: string,
    ptyId: string,
    requireProviderSeeded: boolean
  ): boolean {
    const parsed = parsePaneKey(paneKey)
    const pty = this.ptysById.get(ptyId)
    if (!parsed || !pty) {
      return false
    }
    const pane: RestoredPane = {
      worktreeId: pty.worktreeId,
      tabId: parsed.tabId,
      leafId: parsed.leafId
    }
    if (!this.isRestoredPaneBoundTo(pane, ptyId)) {
      return false
    }
    const pending = this.getWorkspaceSessionForWorktree(pty.worktreeId)
      ?.pendingParkedScrollbackByPaneKey?.[paneKey]
    if (
      !pending ||
      pending.readFailed ||
      (requireProviderSeeded && !pending.providerSeeded) ||
      (pending.ptyId && pending.ptyId !== ptyId)
    ) {
      return false
    }
    return (
      this.store?.retireParkedScrollbackForPane?.({
        worktreeId: pty.worktreeId,
        tabId: parsed.tabId,
        leafId: parsed.leafId,
        hostId: this.getWorkspaceSessionHostIdForWorktree(pty.worktreeId),
        expectedPtyId: ptyId,
        expectedIncarnationId: pending.incarnationId
      }) ?? false
    )
  }
}
