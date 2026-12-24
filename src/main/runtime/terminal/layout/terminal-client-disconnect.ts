import { OrcaRuntimeWithHasRecentTerminalOutputPath } from '../output/terminal-output-path'
import type { RuntimeTerminalDriverState } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeFileCommandSurface } from '../../construction/runtime-file-command-surface'
import { forgetPairedClientTheme } from '../view/terminal-view-attribute-store'

export abstract class OrcaRuntimeWithOnClientDisconnected extends OrcaRuntimeWithHasRecentTerminalOutputPath {
  abstract getMobileDisplayMode(ptyId: string): 'auto' | 'desktop'
  protected abstract pickMostRecentActor(
    inner: Map<string, { clientId: string; lastActedAt: number }>
  ): { clientId: string; lastActedAt: number } | null
  protected abstract setDriver(ptyId: string, next: RuntimeTerminalDriverState): void
  abstract applyRemoteDesktopLayout(ptyId: string, takeBack?: boolean): Promise<boolean>
  protected abstract getAutoRestoreFitMs(): number | null

  declare revokeTerminalFileGrantsForClient: RuntimeFileCommandSurface['revokeTerminalFileGrantsForClient']

  onClientDisconnected(clientId: string): void {
    this.revokeTerminalFileGrantsForClient(clientId)
    forgetPairedClientTheme(clientId)

    // The fallback loop below restores these in place of their cancelled timers.
    const cancelledRestorePtyIds = new Set<string>()
    for (const [ptyId, entry] of this.pendingRestoreTimers) {
      if (entry.clientId === clientId) {
        clearTimeout(entry.timer)
        this.pendingRestoreTimers.delete(ptyId)
        cancelledRestorePtyIds.add(ptyId)
      }
    }

    // A real disconnect ends soft-leave grace immediately; current layout kind, not the old mode flag, decides restoration.
    for (const [ptyId, soft] of this.pendingSoftLeavers) {
      if (soft.clientId !== clientId) {
        continue
      }
      clearTimeout(soft.timer)
      this.pendingSoftLeavers.delete(ptyId)
      const survivor = this.mobileSubscribers.get(ptyId)?.values().next().value
      if (survivor) {
        survivor.reportFocusLost ??= soft.reportFocusLost
      } else {
        soft.reportFocusLost?.()
      }
      // A different phone can take over during the departing phone's grace period.
      const driver = this.getDriver(ptyId)
      if (driver.kind === 'mobile' && driver.clientId !== clientId) {
        continue
      }

      const pending = this.pendingRestoreTimers.get(ptyId)
      if (pending) {
        clearTimeout(pending.timer)
        this.pendingRestoreTimers.delete(ptyId)
      }

      const cur = this.layouts.get(ptyId)
      // Indefinite hold retains phone dimensions until explicit Restore (docs/mobile-fit-hold.md).
      if (this.remoteDesktopFloor.hasViewers(ptyId)) {
        this.setDriver(ptyId, { kind: 'idle' })
        void this.applyRemoteDesktopLayout(ptyId, this.getAutoRestoreFitMs() != null)
        continue
      } else if (cur?.kind === 'phone' && this.getAutoRestoreFitMs() != null) {
        if (this.remoteDesktopFloor.hasHostReclaimTarget(ptyId)) {
          this.setDriver(ptyId, { kind: 'idle' })
          void this.applyRemoteDesktopLayout(ptyId)
          continue
        }
        // Use the soft-leaver's snapshot baseline as a hint, falling
        // through to resolveDesktopRestoreTarget for missing values.
        const fallback = this.resolveDesktopRestoreTarget(ptyId)
        const cols = soft.record.previousCols ?? fallback.cols
        const rows = soft.record.previousRows ?? fallback.rows
        void this.enqueueLayout(ptyId, { kind: 'desktop', cols, rows })
      }
      this.setDriver(ptyId, { kind: 'idle' })
    }

    // Restore only after the last mobile subscriber leaves; surviving peers keep the floor.
    const ptysWithSurvivingPeers: string[] = []
    const ptysToRestore: { ptyId: string; baseline: { cols: number; rows: number } | null }[] = []
    for (const [ptyId, inner] of this.mobileSubscribers) {
      const subscriber = inner.get(clientId)
      if (!subscriber) {
        continue
      }
      // Capture the baseline before deleting its subscriber; restore lookup cannot recover it afterward.
      const baseline =
        subscriber.previousCols != null && subscriber.previousRows != null
          ? { cols: subscriber.previousCols, rows: subscriber.previousRows }
          : null
      inner.delete(clientId)
      this.notifyRemoteTerminalViewPresenceChanged(ptyId)
      if (inner.size > 0) {
        const survivor = inner.values().next().value
        if (survivor) {
          survivor.reportFocusLost ??= subscriber.reportFocusLost
        }
        ptysWithSurvivingPeers.push(ptyId)
      } else {
        this.mobileSubscribers.delete(ptyId)
        ptysToRestore.push({ ptyId, baseline })
        subscriber.reportFocusLost?.()
      }
    }
    for (const { ptyId, baseline } of ptysToRestore) {
      const cur = this.layouts.get(ptyId)
      // Why: Indefinite hold gate — see soft-leaver branch above.
      if (this.remoteDesktopFloor.hasViewers(ptyId)) {
        this.setDriver(ptyId, { kind: 'idle' })
        void this.applyRemoteDesktopLayout(ptyId, this.getAutoRestoreFitMs() != null)
        continue
      } else if (cur?.kind === 'phone' && this.getAutoRestoreFitMs() != null) {
        if (this.remoteDesktopFloor.hasHostReclaimTarget(ptyId)) {
          this.setDriver(ptyId, { kind: 'idle' })
          void this.applyRemoteDesktopLayout(ptyId)
          continue
        }
        const fallback = this.resolveDesktopRestoreTarget(ptyId)
        const cols = baseline?.cols ?? fallback.cols
        const rows = baseline?.rows ?? fallback.rows
        void this.enqueueLayout(ptyId, { kind: 'desktop', cols, rows })
      }
      this.setDriver(ptyId, { kind: 'idle' })
    }

    // If the driver left, elect the most recent surviving actor.
    for (const ptyId of ptysWithSurvivingPeers) {
      const driver = this.getDriver(ptyId)
      if (driver.kind !== 'mobile' || driver.clientId !== clientId) {
        continue
      }
      const inner = this.mobileSubscribers.get(ptyId)
      const next = inner ? this.pickMostRecentActor(inner) : null
      if (!next) {
        continue
      }
      this.setDriver(ptyId, { kind: 'mobile', clientId: next.clientId })

      const mode = this.getMobileDisplayMode(ptyId)
      if (mode === 'desktop') {
        continue
      }
      const nextSub = inner!.get(next.clientId)
      const nextViewport = nextSub?.viewport
      if (!nextViewport) {
        continue
      }
      void this.enqueueLayout(ptyId, {
        kind: 'phone',
        cols: nextViewport.cols,
        rows: nextViewport.rows,
        ownerClientId: next.clientId
      })
    }

    // Older resizeForClient callers have no subscriber record; their override names the owner and lastRendererSizes holds pre-fit dimensions.
    for (const [ptyId, override] of this.terminalFitOverrides) {
      if (override.clientId !== clientId && !cancelledRestorePtyIds.has(ptyId)) {
        continue
      }
      if (this.mobileSubscribers.has(ptyId)) {
        continue
      }
      const cur = this.layouts.get(ptyId)
      if (cur?.kind !== 'phone') {
        continue
      }
      // Legacy clients honor the same indefinite-hold preference.
      if (this.getAutoRestoreFitMs() == null) {
        continue
      }
      if (this.remoteDesktopFloor.hasLayoutState(ptyId)) {
        void this.applyRemoteDesktopLayout(ptyId)
        continue
      }
      const fallback = this.resolveDesktopRestoreTarget(ptyId)
      const cols = override.previousCols ?? fallback.cols
      const rows = override.previousRows ?? fallback.rows
      void this.enqueueLayout(ptyId, { kind: 'desktop', cols, rows })
    }
    // Last: the device's streams and phone presence are released above.
    this.reportFocusLostForDepartedDevice(clientId)
  }
}
