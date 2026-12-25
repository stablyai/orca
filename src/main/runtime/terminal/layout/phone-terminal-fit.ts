import { clampTerminalViewport } from '#shared/terminal/viewport/terminal-viewport'
import type { RuntimeTerminalDriverController } from '../driver/runtime-terminal-driver-controller'
import type { MobileDisplayModes } from './mobile-display-modes'
import type { PhoneFitMemory } from './phone-fit-memory'
import type { PhoneViewers } from './phone-viewers'
import type { TerminalLayouts } from './terminal-layouts'
import type { TerminalSizeHost } from './terminal-size-host'
import type { TerminalSizeRecords } from './terminal-size-records'

export type MobileSubscribeOptions = {
  intent?: 'user'
  presenceOwner?: AbortSignal
}

type PhoneTerminalFitParts = {
  records: TerminalSizeRecords
  phones: PhoneViewers
  phoneFits: PhoneFitMemory
  layouts: TerminalLayouts
  drivers: RuntimeTerminalDriverController
  displayModes: MobileDisplayModes
}

/** Records a phone that views a terminal, and sizes the terminal to it. */
export class PhoneTerminalFit {
  constructor(
    private readonly host: Pick<TerminalSizeHost, 'getTerminalSize' | 'phonesChanged'>,
    private readonly parts: PhoneTerminalFitParts
  ) {}

  // Runtime owns mobile fitting; retain separate client records per PTY. Desktop-mode subscriptions only watch and must not claim the floor.
  async subscribe(
    ptyId: string,
    clientId: string,
    viewport?: { cols: number; rows: number },
    options?: MobileSubscribeOptions
  ): Promise<boolean> {
    try {
      return await this.subscribeCurrent(ptyId, clientId, viewport, options)
    } finally {
      // Every subscribe path mutates the subscribers — resync the daemon
      // background mark once, whatever branch returned.
      this.host.phonesChanged(ptyId)
    }
  }

  private async subscribeCurrent(
    ptyId: string,
    clientId: string,
    viewport?: { cols: number; rows: number },
    options?: MobileSubscribeOptions
  ): Promise<boolean> {
    const { records, phones, phoneFits, displayModes } = this.parts
    // A fresh view must not inherit a departed phone's claim.
    displayModes.resetForFreshViewer(ptyId)
    if (options?.intent === 'user') {
      displayModes.releaseDesktopRestoreHold(ptyId)
    }
    const mode = displayModes.get(ptyId)

    // Any new subscriber supersedes the prior client's pending restore.
    phones.cancelRestore(ptyId)

    // Same-client soft-leave returns retain their prior baseline and fit state.
    const softLeaver = phones.softLeavers.get(ptyId)
    let softLeaverRecord: NonNullable<typeof softLeaver>['record'] | undefined
    if (softLeaver && softLeaver.clientId === clientId) {
      clearTimeout(softLeaver.timer)
      phones.softLeavers.delete(ptyId)
      softLeaverRecord = { ...softLeaver.record, reportFocusLost: softLeaver.reportFocusLost }
    }

    let inner = phones.subscribers.get(ptyId)
    if (!inner) {
      inner = new Map()
      phones.subscribers.set(ptyId, inner)
    }

    // Capture before fitting; peer joiners inherit no baseline. An indefinite hold's override outranks current phone dimensions.
    const heldOverride = records.fitOverrides.get(ptyId)
    const prior = inner.get(clientId) ?? softLeaverRecord
    const someoneAlreadyFitted = [...inner.values()].some((s) => s.wasResizedToPhone)
    const currentSize = this.host.getTerminalSize(ptyId)
    // A saved grid supplies Restore dimensions, never permission for a passive viewer to drive.
    const rendererSize =
      records.rendererSizes.get(ptyId) ?? phoneFits.savedBaseline(ptyId, currentSize)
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
    return this.fit(ptyId, clientId, { cols: clampedCols, rows: clampedRows })
  }

  async fit(
    ptyId: string,
    clientId: string,
    viewport: { cols: number; rows: number }
  ): Promise<boolean> {
    const { records, phones, layouts, drivers, displayModes } = this.parts
    const choice = displayModes.holdChoice(ptyId)
    const floor = drivers.beginMobileInputFloor(ptyId, clientId)
    const releaseFreshLayout = records.freshLayouts.acquire(ptyId)
    try {
      const result = await layouts.enqueue(
        ptyId,
        { kind: 'phone', ...viewport, ownerClientId: clientId },
        choice
      )
      const live = phones.subscribers.get(ptyId)?.get(clientId)
      if (
        result.ok &&
        live &&
        records.layouts.get(ptyId) === result.state &&
        displayModes.currentChoice(ptyId) === choice
      ) {
        live.wasResizedToPhone = true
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
