import type { RuntimeTerminalDriverController } from '../driver/runtime-terminal-driver-controller'
import type { MobileDisplayModes } from './mobile-display-modes'
import { pickEarliestRestoreTarget, pickMostRecentActor } from './mobile-subscriber-picks'
import { MOBILE_SOFT_LEAVE_GRACE_MS } from './mobile-terminal-presence-timing'
import type { PhoneFitMemory } from './phone-fit-memory'
import type { PhoneTerminalFloor } from './phone-terminal-floor'
import type { PhoneViewer, PhoneViewers } from './phone-viewers'
import type { RemoteDesktopTerminalFloor } from './remote-desktop-terminal-floor'
import type { TerminalLayouts } from './terminal-layouts'
import type { TerminalSizeHost } from './terminal-size-host'
import type { TerminalSizeRecords } from './terminal-size-records'

type PhoneTerminalDeparturesParts = {
  records: TerminalSizeRecords
  phones: PhoneViewers
  phoneFits: PhoneFitMemory
  layouts: TerminalLayouts
  drivers: RuntimeTerminalDriverController
  remoteDesktops: RemoteDesktopTerminalFloor
  displayModes: MobileDisplayModes
  phoneFloor: PhoneTerminalFloor
}

/** The grid before the phone's fit, which a missing value leaves to the desktop's own. */
type RestoreBaseline = Pick<PhoneViewer, 'previousCols' | 'previousRows'> | null

/** Releases what a phone held of a terminal when it stops viewing or disconnects. */
export class PhoneTerminalDepartures {
  constructor(
    private readonly host: Pick<TerminalSizeHost, 'getTerminalSize' | 'phonesChanged'>,
    private readonly parts: PhoneTerminalDeparturesParts
  ) {}

  // Only the last subscriber schedules restore; surviving peers retain the floor and elect their most recent actor. Debounce avoids tab-switch resize thrashing.
  unsubscribe(ptyId: string, clientId: string): void {
    const {
      records,
      phones,
      phoneFits,
      layouts,
      drivers,
      remoteDesktops,
      displayModes,
      phoneFloor
    } = this.parts
    const inner = phones.subscribers.get(ptyId)
    if (!inner) {
      return
    }
    const subscriber = inner.get(clientId)
    if (!subscriber) {
      return
    }
    const wasResizedToPhone = subscriber.wasResizedToPhone

    inner.delete(clientId)
    this.host.phonesChanged(ptyId)

    if (inner.size > 0) {
      const survivor = inner.values().next().value
      if (survivor) {
        survivor.reportFocusLost ??= subscriber.reportFocusLost
      }
      // Donate the departing baseline to the earliest surviving subscriber; peer joiners against phone-fit dimensions have none.
      if (
        subscriber.previousCols != null &&
        subscriber.previousRows != null &&
        !pickEarliestRestoreTarget(inner)
      ) {
        let earliestSurvivor: { clientId: string; subscribedAt: number } | null = null
        for (const sub of inner.values()) {
          if (earliestSurvivor === null || sub.subscribedAt < earliestSurvivor.subscribedAt) {
            earliestSurvivor = { clientId: sub.clientId, subscribedAt: sub.subscribedAt }
          }
        }
        if (earliestSurvivor) {
          const heir = inner.get(earliestSurvivor.clientId)
          if (heir) {
            heir.previousCols = subscriber.previousCols
            heir.previousRows = subscriber.previousRows
          }
        }
      }
      // Elect the surviving actor when the active phone leaves, keeping banner ownership and viewport aligned.
      const driver = drivers.get(ptyId)
      if (driver.kind === 'mobile' && driver.clientId === clientId) {
        const next = pickMostRecentActor(inner)
        if (next) {
          drivers.set(ptyId, { kind: 'mobile', clientId: next.clientId })
          // Fire-and-forget — handleMobileUnsubscribe stays sync; applyLayout
          // failures self-recover on the next gesture.
          void phoneFloor.applyDisplayMode(ptyId)
        }
      }
      return
    }

    phones.subscribers.delete(ptyId)
    const mode = displayModes.get(ptyId)

    // Hold mobile ownership ~250ms to avoid banner flashes on older-client resubscribe.
    const existingSoft = phones.softLeavers.get(ptyId)
    if (existingSoft) {
      clearTimeout(existingSoft.timer)
      phones.softLeavers.delete(ptyId)
    }
    const softTimer = setTimeout(() => {
      const soft = phones.softLeavers.get(ptyId)
      phones.softLeavers.delete(ptyId)
      if (!phones.subscribers.has(ptyId)) {
        drivers.set(ptyId, { kind: 'idle' })
        if (remoteDesktops.hasViewers(ptyId)) {
          // A held phone fit waits for its restore timer, or for Restore when held indefinitely.
          const takeBack =
            phoneFits.getAutoRestoreMs() != null &&
            !phones.restoreTimers.has(ptyId) &&
            !records.fitOverrides.has(ptyId)
          void remoteDesktops.applyLayout(ptyId, takeBack)
        }
      }
      phones.handOverFocusReport(ptyId, soft?.reportFocusLost)
    }, MOBILE_SOFT_LEAVE_GRACE_MS)
    if (typeof softTimer.unref === 'function') {
      softTimer.unref()
    }
    phones.softLeavers.set(ptyId, {
      clientId,
      timer: softTimer,
      reportFocusLost: existingSoft?.reportFocusLost ?? subscriber.reportFocusLost,
      record: {
        clientId: subscriber.clientId,
        viewport: subscriber.viewport,
        wasResizedToPhone: subscriber.wasResizedToPhone,
        previousCols: subscriber.previousCols,
        previousRows: subscriber.previousRows,
        subscribedAt: subscriber.subscribedAt,
        lastActedAt: subscriber.lastActedAt
      }
    })

    const pendingDesktopRestore = mode === 'desktop' && records.fitOverrides.has(ptyId)
    const pendingPhoneFit = layouts.hasPendingPhoneFit(ptyId)
    if (
      (mode === 'auto' &&
        (wasResizedToPhone || records.fitOverrides.has(ptyId) || pendingPhoneFit)) ||
      pendingDesktopRestore
    ) {
      phones.cancelRestore(ptyId)
      // Null auto-restore means hold phone dimensions until explicit desktop Restore; finite values restore after the last unsubscribe.
      const autoRestoreMs = phoneFits.getAutoRestoreMs()
      if (autoRestoreMs == null) {
        // Indefinite hold retains the fit override while soft-leave grace releases input ownership.
      } else {
        // Snapshot the baseline before subscriber deletion; timer-time fallback could read current phone dimensions.
        const fallback = pendingDesktopRestore
          ? layouts.resolveDesktopRestoreTarget(ptyId)
          : records.rendererSizes.get(ptyId)
        const restoreCols =
          subscriber.previousCols ?? fallback?.cols ?? this.host.getTerminalSize(ptyId)?.cols ?? 80
        const restoreRows =
          subscriber.previousRows ?? fallback?.rows ?? this.host.getTerminalSize(ptyId)?.rows ?? 24
        const timer = setTimeout(() => {
          if (phones.restoreTimers.get(ptyId)?.timer !== timer) {
            return
          }
          phones.restoreTimers.delete(ptyId)
          if (phones.isActive(ptyId) || !records.fitOverrides.has(ptyId)) {
            return
          }
          if (remoteDesktops.hasLayoutState(ptyId)) {
            void remoteDesktops.applyLayout(ptyId, true)
            return
          }
          const latestRendererSize = records.rendererSizes.get(ptyId)
          void layouts.enqueue(ptyId, {
            kind: 'desktop',
            cols: latestRendererSize?.cols ?? restoreCols,
            rows: latestRendererSize?.rows ?? restoreRows
          })
        }, autoRestoreMs)
        // Pending mobile restores must not keep Electron alive after its windows/transports stop.
        if (typeof timer.unref === 'function') {
          timer.unref()
        }

        phones.restoreTimers.set(ptyId, { timer, clientId })
      }
    }
  }

  disconnect(clientId: string): void {
    const cancelledRestorePtyIds = this.cancelRestoreTimers(clientId)
    this.endSoftLeaves(clientId)
    const { stillViewedPtyIds, vacated } = this.removeSubscriber(clientId)
    for (const { ptyId, baseline } of vacated) {
      this.settleVacated(ptyId, baseline)
    }
    for (const ptyId of stillViewedPtyIds) {
      this.handOverDriver(ptyId, clientId)
    }
    this.restoreUnviewedFits(clientId, cancelledRestorePtyIds)
  }

  /** The terminals returned still need the restore their timer would have done. */
  private cancelRestoreTimers(clientId: string): Set<string> {
    const { phones } = this.parts
    const cancelledPtyIds = new Set<string>()
    for (const [ptyId, entry] of phones.restoreTimers) {
      if (entry.clientId === clientId) {
        clearTimeout(entry.timer)
        phones.restoreTimers.delete(ptyId)
        cancelledPtyIds.add(ptyId)
      }
    }
    return cancelledPtyIds
  }

  // A real disconnect ends soft-leave grace immediately; current layout kind, not the old mode flag, decides restoration.
  private endSoftLeaves(clientId: string): void {
    const { phones, drivers } = this.parts
    for (const [ptyId, soft] of phones.softLeavers) {
      if (soft.clientId !== clientId) {
        continue
      }
      clearTimeout(soft.timer)
      phones.softLeavers.delete(ptyId)
      phones.handOverFocusReport(ptyId, soft.reportFocusLost)
      // A different phone can take over during the departing phone's grace period.
      const driver = drivers.get(ptyId)
      if (driver.kind === 'mobile' && driver.clientId !== clientId) {
        continue
      }

      phones.cancelRestore(ptyId)

      // The soft-leaver's snapshot baseline is a hint; missing values fall through.
      this.settleVacated(ptyId, soft.record)
    }
  }

  /** Splits the terminals it viewed: another phone still views them, or none does (`vacated`). */
  private removeSubscriber(clientId: string): {
    stillViewedPtyIds: string[]
    vacated: { ptyId: string; baseline: RestoreBaseline }[]
  } {
    const { phones } = this.parts
    const stillViewedPtyIds: string[] = []
    const vacated: { ptyId: string; baseline: RestoreBaseline }[] = []
    for (const [ptyId, inner] of phones.subscribers) {
      const subscriber = inner.get(clientId)
      if (!subscriber) {
        continue
      }
      // Capture the baseline before deleting its subscriber; restore lookup cannot recover it afterward.
      const baseline =
        subscriber.previousCols != null && subscriber.previousRows != null
          ? { previousCols: subscriber.previousCols, previousRows: subscriber.previousRows }
          : null
      inner.delete(clientId)
      this.host.phonesChanged(ptyId)
      if (inner.size > 0) {
        const survivor = inner.values().next().value
        if (survivor) {
          survivor.reportFocusLost ??= subscriber.reportFocusLost
        }
        stillViewedPtyIds.push(ptyId)
      } else {
        phones.subscribers.delete(ptyId)
        vacated.push({ ptyId, baseline })
        subscriber.reportFocusLost?.()
      }
    }
    return { stillViewedPtyIds, vacated }
  }

  /** If the driver left, its most recently active peer drives, at that phone's size. */
  private handOverDriver(ptyId: string, leavingClientId: string): void {
    const { phones, layouts, drivers, displayModes } = this.parts
    const driver = drivers.get(ptyId)
    if (driver.kind !== 'mobile' || driver.clientId !== leavingClientId) {
      return
    }
    const inner = phones.subscribers.get(ptyId)
    const next = inner ? pickMostRecentActor(inner) : null
    if (!next) {
      return
    }
    drivers.set(ptyId, { kind: 'mobile', clientId: next.clientId })

    if (displayModes.get(ptyId) === 'desktop') {
      return
    }
    const nextViewport = inner!.get(next.clientId)?.viewport
    if (!nextViewport) {
      return
    }
    void layouts.enqueue(ptyId, {
      kind: 'phone',
      cols: nextViewport.cols,
      rows: nextViewport.rows,
      ownerClientId: next.clientId
    })
  }

  // Older resizeForClient callers have no subscriber record; their override names the owner and records.rendererSizes holds pre-fit dimensions.
  private restoreUnviewedFits(clientId: string, cancelledRestorePtyIds: Set<string>): void {
    const { records, phones, phoneFits, layouts, remoteDesktops } = this.parts
    for (const [ptyId, override] of records.fitOverrides) {
      if (override.clientId !== clientId && !cancelledRestorePtyIds.has(ptyId)) {
        continue
      }
      if (phones.subscribers.has(ptyId)) {
        continue
      }
      if (records.layouts.get(ptyId)?.kind !== 'phone') {
        continue
      }
      // Legacy clients honor the same indefinite-hold preference.
      if (phoneFits.getAutoRestoreMs() == null) {
        continue
      }
      if (remoteDesktops.hasLayoutState(ptyId)) {
        void remoteDesktops.applyLayout(ptyId, true)
        continue
      }
      const fallback = layouts.resolveDesktopRestoreTarget(ptyId)
      const cols = override.previousCols ?? fallback.cols
      const rows = override.previousRows ?? fallback.rows
      void layouts.enqueue(ptyId, { kind: 'desktop', cols, rows })
    }
  }

  /** No phone is left: a remote desktop, the desktop, or an indefinite hold takes the size over. */
  private settleVacated(ptyId: string, baseline: RestoreBaseline): void {
    const { records, phoneFits, layouts, drivers, remoteDesktops } = this.parts
    // Indefinite hold retains phone dimensions until explicit Restore.
    if (remoteDesktops.hasViewers(ptyId)) {
      drivers.set(ptyId, { kind: 'idle' })
      void remoteDesktops.applyLayout(ptyId, phoneFits.getAutoRestoreMs() != null)
      return
    }
    if (records.layouts.get(ptyId)?.kind === 'phone' && phoneFits.getAutoRestoreMs() != null) {
      if (remoteDesktops.hasHostReclaimTarget(ptyId)) {
        drivers.set(ptyId, { kind: 'idle' })
        void remoteDesktops.applyLayout(ptyId, true)
        return
      }
      const fallback = layouts.resolveDesktopRestoreTarget(ptyId)
      const cols = baseline?.previousCols ?? fallback.cols
      const rows = baseline?.previousRows ?? fallback.rows
      void layouts.enqueue(ptyId, { kind: 'desktop', cols, rows })
    }
    drivers.set(ptyId, { kind: 'idle' })
  }
}
