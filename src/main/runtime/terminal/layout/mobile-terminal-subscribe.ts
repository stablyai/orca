import { clampTerminalViewport } from '../../../../shared/terminal/viewport/terminal-viewport'
import { OrcaRuntimeWithApplyLayout } from './terminal-layout-application'

export type MobileSubscribeOptions = {
  intent?: 'user'
  presenceOwner?: AbortSignal
}

export abstract class OrcaRuntimeWithHandleMobileSubscribe extends OrcaRuntimeWithApplyLayout {
  // Runtime owns mobile fitting; retain separate client records per PTY. Desktop-mode subscriptions only watch and must not claim the floor.
  async handleMobileSubscribe(
    ptyId: string,
    clientId: string,
    viewport?: { cols: number; rows: number },
    options?: MobileSubscribeOptions
  ): Promise<boolean> {
    try {
      return await this.handleMobileSubscribeInternal(ptyId, clientId, viewport, options)
    } finally {
      // Every subscribe path mutates mobileSubscribers — resync the daemon
      // background mark once, whatever branch returned.
      this.notifyRemoteTerminalViewPresenceChanged(ptyId)
    }
  }

  private async handleMobileSubscribeInternal(
    ptyId: string,
    clientId: string,
    viewport?: { cols: number; rows: number },
    options?: MobileSubscribeOptions
  ): Promise<boolean> {
    // A fresh view must not inherit a departed phone's claim.
    this.mobileDisplayModes.resetForFreshViewer(ptyId)
    if (options?.intent === 'user') {
      this.mobileDisplayModes.releaseDesktopRestoreHold(ptyId)
    }
    const mode = this.getMobileDisplayMode(ptyId)

    // Any new subscriber supersedes the prior client's pending restore.
    const pendingRestore = this.pendingRestoreTimers.get(ptyId)
    if (pendingRestore) {
      clearTimeout(pendingRestore.timer)
      this.pendingRestoreTimers.delete(ptyId)
    }

    // Same-client soft-leave returns retain their prior baseline and fit state.
    const softLeaver = this.pendingSoftLeavers.get(ptyId)
    let softLeaverRecord: NonNullable<typeof softLeaver>['record'] | undefined
    if (softLeaver && softLeaver.clientId === clientId) {
      clearTimeout(softLeaver.timer)
      this.pendingSoftLeavers.delete(ptyId)
      softLeaverRecord = { ...softLeaver.record, reportFocusLost: softLeaver.reportFocusLost }
    }

    let inner = this.mobileSubscribers.get(ptyId)
    if (!inner) {
      inner = new Map()
      this.mobileSubscribers.set(ptyId, inner)
    }

    // Capture before fitting; peer joiners inherit no baseline. An indefinite hold's override outranks current phone dimensions.
    const heldOverride = this.terminalFitOverrides.get(ptyId)
    const prior = inner.get(clientId) ?? softLeaverRecord
    const someoneAlreadyFitted = [...inner.values()].some((s) => s.wasResizedToPhone)
    const currentSize = this.getTerminalSize(ptyId)
    // A saved grid supplies Restore dimensions, never permission for a passive viewer to drive.
    const rendererSize =
      this.lastRendererSizes.get(ptyId) ?? this.savedPhoneFitBaseline(ptyId, currentSize)
    const freshDesktopCols = someoneAlreadyFitted
      ? null
      : (rendererSize?.cols ?? currentSize?.cols ?? null)
    const freshDesktopRows = someoneAlreadyFitted
      ? null
      : (rendererSize?.rows ?? currentSize?.rows ?? null)
    const preservePriorBaseline = heldOverride != null || prior?.wasResizedToPhone === true
    const previousCols = preservePriorBaseline
      ? (prior?.previousCols ?? heldOverride?.previousCols ?? freshDesktopCols)
      : (freshDesktopCols ?? prior?.previousCols ?? null)
    const previousRows = preservePriorBaseline
      ? (prior?.previousRows ?? heldOverride?.previousRows ?? freshDesktopRows)
      : (freshDesktopRows ?? prior?.previousRows ?? null)
    const now = Date.now()
    const subscribedAt = prior?.subscribedAt ?? now

    if (!viewport) {
      // Unmeasured mobile views retain the subscriber and desktop baseline until a later viewport update.
      inner.set(clientId, {
        presenceOwner: options?.presenceOwner ?? prior?.presenceOwner,
        clientId,
        viewport: null,
        wasResizedToPhone: softLeaverRecord?.wasResizedToPhone ?? false,
        previousCols,
        previousRows,
        subscribedAt,
        lastActedAt: now,
        reportFocusLost: prior?.reportFocusLost
      })
      return false
    }

    const { cols: clampedCols, rows: clampedRows } = clampTerminalViewport(
      viewport.cols,
      viewport.rows
    )

    if (mode === 'desktop') {
      // Desktop-mode subscribe is passive (including iOS resume inside soft-leave grace); capture no baseline or floor (#28487).
      inner.set(clientId, {
        presenceOwner: options?.presenceOwner ?? prior?.presenceOwner,
        clientId,
        viewport,
        wasResizedToPhone: false,
        previousCols: null,
        previousRows: null,
        subscribedAt,
        lastActedAt: now,
        reportFocusLost: prior?.reportFocusLost
      })
      return false
    }

    inner.set(clientId, {
      presenceOwner: options?.presenceOwner ?? prior?.presenceOwner,
      clientId,
      viewport,
      wasResizedToPhone: prior?.wasResizedToPhone ?? false,
      previousCols,
      previousRows,
      subscribedAt,
      lastActedAt: now,
      reportFocusLost: prior?.reportFocusLost
    })

    // Subscribe-fresh in auto mode takes the floor. Headless hosts start in desktop mode, so a lone viewer arrives here only after input or a phone-mode request.
    return this.fitSubscribedPhone(ptyId, clientId, { cols: clampedCols, rows: clampedRows })
  }
}
