import {
  OrcaRuntimeWithHandleMobileSubscribe,
  type MobileSubscribeOptions
} from './mobile-terminal-subscribe'
import { clampTerminalViewport } from '../../../../shared/terminal/viewport/terminal-viewport'

export abstract class OrcaRuntimeWithHandleMobileSubscribeInternal extends OrcaRuntimeWithHandleMobileSubscribe {
  protected async handleMobileSubscribeInternal(
    ptyId: string,
    clientId: string,
    viewport?: { cols: number; rows: number },
    options?: MobileSubscribeOptions
  ): Promise<boolean> {
    // A fresh view must not inherit a departed phone's claim.
    this.resetMobileDisplayModeForFreshViewer(ptyId)
    const clearedRestoreHold =
      options?.intent === 'user' && this.clearDesktopRestoreHoldForExplicitMobileOpen(ptyId)
    const mode = this.getMobileDisplayMode(ptyId)

    // Any new subscriber supersedes the prior client's pending restore.
    const pendingRestore = this.pendingRestoreTimers.get(ptyId)
    if (pendingRestore) {
      clearTimeout(pendingRestore.timer)
      this.pendingRestoreTimers.delete(ptyId)
    }

    // Same-client soft-leave returns retain their original desktop baseline; clearing a Restore hold falls through to re-capture baseline and phone-fit flags.
    const softLeaver = this.pendingSoftLeavers.get(ptyId)
    let fallbackSoftLeaverRecord: NonNullable<typeof softLeaver>['record'] | null = null
    if (softLeaver && softLeaver.clientId === clientId) {
      clearTimeout(softLeaver.timer)
      this.pendingSoftLeavers.delete(ptyId)
      if (clearedRestoreHold) {
        fallbackSoftLeaverRecord = softLeaver.record
      } else {
        let inner = this.mobileSubscribers.get(ptyId)
        if (!inner) {
          inner = new Map()
          this.mobileSubscribers.set(ptyId, inner)
        }
        const fitsPhone = viewport !== undefined && mode !== 'desktop'
        const someoneAlreadyFitted = Array.from(inner.values()).some((s) => s.wasResizedToPhone)
        const currentSize = fitsPhone && !someoneAlreadyFitted ? this.getTerminalSize(ptyId) : null
        const rendererSize =
          fitsPhone && !someoneAlreadyFitted ? this.lastRendererSizes.get(ptyId) : null
        inner.set(clientId, {
          ...softLeaver.record,
          viewport: viewport ?? null,
          wasResizedToPhone: softLeaver.record.wasResizedToPhone || fitsPhone,
          previousCols:
            softLeaver.record.previousCols ??
            (fitsPhone ? (rendererSize?.cols ?? currentSize?.cols ?? null) : null),
          previousRows:
            softLeaver.record.previousRows ??
            (fitsPhone ? (rendererSize?.rows ?? currentSize?.rows ?? null) : null),
          lastActedAt: Date.now()
        })
        if (!viewport) {
          return false
        }
        // Why: an iOS resume resubscribes inside this grace; after a desktop take-back it must stay passive like a fresh subscribe (#28487).
        if (mode !== 'desktop') {
          this.setDriver(ptyId, { kind: 'mobile', clientId })
          const { cols: clampedCols, rows: clampedRows } = clampTerminalViewport(
            viewport.cols,
            viewport.rows
          )
          this.freshSubscribeGuard.add(ptyId)
          try {
            await this.enqueueLayout(ptyId, {
              kind: 'phone',
              cols: clampedCols,
              rows: clampedRows,
              ownerClientId: clientId
            })
          } finally {
            this.freshSubscribeGuard.delete(ptyId)
          }
        }
        return true
      }
    }

    let inner = this.mobileSubscribers.get(ptyId)
    if (!inner) {
      inner = new Map()
      this.mobileSubscribers.set(ptyId, inner)
    }

    // Capture before fitting; peer joiners inherit no baseline. An indefinite hold's override outranks current phone dimensions.
    const heldOverride = this.terminalFitOverrides.get(ptyId)
    const existing = inner.get(clientId)
    const someoneAlreadyFitted = [...inner.values()].some((s) => s.wasResizedToPhone)
    const currentSize = this.getTerminalSize(ptyId)
    const rendererSize = this.lastRendererSizes.get(ptyId)
    const previousCols =
      existing?.previousCols ??
      fallbackSoftLeaverRecord?.previousCols ??
      heldOverride?.previousCols ??
      (someoneAlreadyFitted ? null : (rendererSize?.cols ?? currentSize?.cols ?? null))
    const previousRows =
      existing?.previousRows ??
      fallbackSoftLeaverRecord?.previousRows ??
      heldOverride?.previousRows ??
      (someoneAlreadyFitted ? null : (rendererSize?.rows ?? currentSize?.rows ?? null))
    const now = Date.now()
    const subscribedAt = existing?.subscribedAt ?? now

    if (!viewport) {
      // Unmeasured mobile views retain the subscriber and desktop baseline until a later viewport update.
      inner.set(clientId, {
        clientId,
        viewport: null,
        wasResizedToPhone: false,
        previousCols,
        previousRows,
        subscribedAt,
        lastActedAt: now
      })
      return false
    }

    const { cols: clampedCols, rows: clampedRows } = clampTerminalViewport(
      viewport.cols,
      viewport.rows
    )

    if (mode === 'desktop') {
      // Desktop-mode subscribe is passive; capture no baseline or floor until a deliberate gesture.
      inner.set(clientId, {
        clientId,
        viewport,
        wasResizedToPhone: false,
        previousCols: null,
        previousRows: null,
        subscribedAt,
        lastActedAt: now
      })
      return false
    }

    inner.set(clientId, {
      clientId,
      viewport,
      wasResizedToPhone: true,
      previousCols,
      previousRows,
      subscribedAt,
      lastActedAt: now
    })

    // Subscribe-fresh in auto mode takes the floor. Headless hosts start in desktop mode, so a lone viewer arrives here only after input or a phone-mode request.
    this.setDriver(ptyId, { kind: 'mobile', clientId })

    // The first transition has no layout entry yet; admit it through the fresh-subscribe guard.
    this.freshSubscribeGuard.add(ptyId)
    try {
      await this.enqueueLayout(ptyId, {
        kind: 'phone',
        cols: clampedCols,
        rows: clampedRows,
        ownerClientId: clientId
      })
    } finally {
      this.freshSubscribeGuard.delete(ptyId)
    }

    return true
  }
}
