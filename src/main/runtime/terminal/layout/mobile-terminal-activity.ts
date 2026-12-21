import { OrcaRuntimeWithMarkPtyLivenessUnverifiable } from './terminal-input-floor'
import type { RuntimeTerminalDriverState } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { clampTerminalViewport } from '../../../../shared/terminal/viewport/terminal-viewport'

export abstract class OrcaRuntimeWithMobileTookFloor extends OrcaRuntimeWithMarkPtyLivenessUnverifiable {
  abstract applyMobileDisplayMode(ptyId: string): Promise<boolean>
  abstract setMobileDisplayMode(ptyId: string, mode: 'auto' | 'desktop'): void

  // Mobile gestures reclaim desktop take-back and fit the active viewport; mobile-to-mobile handoffs preserve resize.
  async mobileTookFloor(
    ptyId: string,
    clientId: string,
    previousFloor?: RuntimeTerminalDriverState,
    isCurrent?: () => boolean
  ): Promise<void> {
    if (!isCurrent) {
      await this.beginMobileInputFloor(ptyId, clientId)?.commit()
      return
    }
    const inner = this.mobileSubscribers.get(ptyId)
    const sub = inner?.get(clientId)
    const softLeaver = this.pendingSoftLeavers.get(ptyId)
    // Why: native chat pauses terminal output, so its later sends have no
    // subscriber lifecycle that could release a newly-created desktop lock.
    if (!sub && softLeaver?.clientId !== clientId) {
      return
    }
    if (sub) {
      sub.lastActedAt = Date.now()
    }
    const prev = previousFloor ?? this.getDriver(ptyId)
    const currentMode = this.getMobileDisplayMode(ptyId)
    const pinnedDesktop = this.mobileDisplayModes.get(ptyId) === 'desktop'
    // Mobile input clears temporary desktop holds and passive defaults while preserving explicit width choices.
    if (pinnedDesktop) {
      if (this.savedPhoneFitBaseline(ptyId)) {
        const releaseFreshLayout = this.freshSubscribeGuard.acquire(ptyId)
        try {
          await this.enqueueLayout(ptyId, this.remoteDesktopFloor.getDesktopWidthTarget(ptyId))
        } finally {
          releaseFreshLayout()
        }
      } else if (this.layouts.get(ptyId)?.kind === 'phone') {
        await this.applyMobileDisplayMode(ptyId)
      }
    } else if (prev.kind === 'desktop' || currentMode === 'desktop') {
      if (currentMode === 'desktop') {
        this.commitMobileDisplayMode(ptyId, 'auto')
      }
      await this.applyMobileDisplayMode(ptyId)
    }
    // Newer input or disconnect can supersede an asynchronous phone-fit.
    if (
      !isCurrent() ||
      (!this.mobileSubscribers.get(ptyId)?.has(clientId) &&
        this.pendingSoftLeavers.get(ptyId)?.clientId !== clientId)
    ) {
      return
    }
    this.setDriver(ptyId, { kind: 'mobile', clientId })
  }

  // Update subscribed viewports inline to avoid banner flashes and recapturing phone-fit restore baselines during resubscribe.
  async updateMobileViewport(
    ptyId: string,
    clientId: string,
    viewport: { cols: number; rows: number },
    claim = false
  ): Promise<{ updated: boolean; applied: boolean }> {
    const inner = this.mobileSubscribers.get(ptyId)
    const sub = inner?.get(clientId)
    if (!sub) {
      return { updated: false, applied: false }
    }
    if (claim) {
      if (this.mobileDisplayModes.get(ptyId) !== 'desktop-restore-hold') {
        return { updated: true, applied: false }
      }
      this.mobileDisplayModes.delete(ptyId)
      const sz = this.lastRendererSizes.get(ptyId) ?? this.getTerminalSize(ptyId)
      sub.previousCols ??= sz?.cols ?? null
      sub.previousRows ??= sz?.rows ?? null
    }
    sub.viewport = viewport
    sub.lastActedAt = Date.now()

    const mode = this.getMobileDisplayMode(ptyId)
    if (mode === 'desktop') {
      // Watching at desktop dims — viewport is informational only.
      return { updated: true, applied: false }
    }
    if (!claim && this.getDriver(ptyId).kind === 'desktop') {
      return { updated: true, applied: false }
    }
    // Drive PTY dims by the most-recent-actor (just updated to this client).
    const winner = this.pickMostRecentActor(inner!)
    if (!winner) {
      return { updated: false, applied: false }
    }
    const winnerSub = inner!.get(winner.clientId)
    const driveViewport = winnerSub?.viewport ?? viewport
    const { cols: clampedCols, rows: clampedRows } = clampTerminalViewport(
      driveViewport.cols,
      driveViewport.rows
    )

    return {
      updated: true,
      applied: await this.fitSubscribedPhone(ptyId, winner.clientId, {
        cols: clampedCols,
        rows: clampedRows
      })
    }
  }

  protected async fitSubscribedPhone(
    ptyId: string,
    clientId: string,
    viewport: { cols: number; rows: number }
  ): Promise<boolean> {
    const sub = this.mobileSubscribers.get(ptyId)?.get(clientId)
    const choice = this.mobileDisplayModeChoices.get(ptyId) ?? Symbol()
    this.mobileDisplayModeChoices.set(ptyId, choice)
    const floor = this.beginMobileInputFloor(ptyId, clientId)
    const releaseFreshLayout = this.freshSubscribeGuard.acquire(ptyId)
    try {
      const result = await this.enqueueLayout(
        ptyId,
        { kind: 'phone', ...viewport, ownerClientId: clientId },
        choice
      )
      if (
        result.ok &&
        sub &&
        this.layouts.get(ptyId) === result.state &&
        this.mobileDisplayModeChoices.get(ptyId) === choice &&
        this.mobileSubscribers.get(ptyId)?.get(clientId) === sub
      ) {
        sub.wasResizedToPhone = true
        await floor?.commit()
      } else {
        floor?.rollback()
      }
      return result.ok
    } catch (error) {
      floor?.rollback()
      throw error
    } finally {
      releaseFreshLayout()
    }
  }
}
