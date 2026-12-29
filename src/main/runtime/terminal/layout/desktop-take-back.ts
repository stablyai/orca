import type { RuntimeTerminalDriverController } from '../driver/runtime-terminal-driver-controller'
import type { MobileDisplayModes } from './mobile-display-modes'
import type { PhoneFitMemory } from './phone-fit-memory'
import type { PhoneViewers } from './phone-viewers'
import type { RemoteDesktopTerminalFloor } from './remote-desktop-terminal-floor'
import type { TerminalLayouts } from './terminal-layouts'
import type { TerminalSizeRecords } from './terminal-size-records'

export type DesktopTakeBackParts = {
  records: TerminalSizeRecords
  phones: PhoneViewers
  phoneFits: PhoneFitMemory
  layouts: TerminalLayouts
  drivers: RuntimeTerminalDriverController
  remoteDesktops: RemoteDesktopTerminalFloor
  displayModes: MobileDisplayModes
}

/** Gives a terminal a phone drives or fitted back to the desktop. */
export class DesktopTakeBack {
  private readonly desktopRestores = new Map<
    string,
    { choice: symbol | undefined; isCurrent: () => boolean; promise: Promise<boolean> }
  >()

  constructor(private readonly parts: DesktopTakeBackParts) {}

  // Success reflects live layout, not durability. An abrupt stop before the pane save can lose the release.
  // Hold desktop mode across passive phone resubscribes; explicit mobile open or input reclaims it (#28487, #58757).
  reclaim(ptyId: string): Promise<boolean> {
    const { displayModes, drivers } = this.parts
    const pending = this.desktopRestores.get(ptyId)
    if (pending?.isCurrent() && pending.choice === displayModes.currentChoice(ptyId)) {
      return pending.promise
    }
    const reclaim = drivers.beginDesktopReclaim(ptyId)
    const isCurrent = () => reclaim.isCurrent() && displayModes.get(ptyId) === 'desktop'
    const restore = this.reclaimWhileCurrent(ptyId, isCurrent)
    const entry = {
      choice: displayModes.currentChoice(ptyId),
      isCurrent,
      promise: restore
        .then((restored) => restored && isCurrent())
        .finally(() => {
          reclaim.finish()
          if (this.desktopRestores.get(ptyId) === entry) {
            this.desktopRestores.delete(ptyId)
          }
        })
    }
    this.desktopRestores.set(ptyId, entry)
    return entry.promise
  }

  private async reclaimWhileCurrent(ptyId: string, isCurrent: () => boolean): Promise<boolean> {
    const { records, phones, phoneFits, layouts, drivers, remoteDesktops, displayModes } =
      this.parts
    phones.cancelPendingChanges(ptyId)
    const savedBaseline = phoneFits.savedBaseline(ptyId)
    const heldOverride = records.fitOverrides.get(ptyId)
    if (savedBaseline || heldOverride || phones.isActive(ptyId)) {
      displayModes.holdForDesktopRestore(ptyId)
      const previousLayout = records.layouts.get(ptyId)
      const fitted = [...(phones.subscribers.get(ptyId)?.values() ?? [])].filter(
        (sub) => sub.wasResizedToPhone
      )
      for (const sub of fitted) {
        sub.wasResizedToPhone = false
      }
      let restored: boolean
      if (savedBaseline || remoteDesktops.hasLayoutState(ptyId)) {
        drivers.set(ptyId, { kind: 'idle' })
        restored = await remoteDesktops.applyLayout(ptyId, true)
      } else {
        const target = layouts.resolveDesktopRestoreTarget(ptyId)
        const releaseFreshLayout = records.freshLayouts.acquire(ptyId)
        try {
          restored = (await layouts.enqueue(ptyId, { kind: 'desktop', ...target })).ok
        } finally {
          releaseFreshLayout()
        }
      }
      const layout = records.layouts.get(ptyId)
      if (!restored && layout?.kind === 'phone' && layout === previousLayout) {
        for (const sub of fitted) {
          sub.wasResizedToPhone = true
        }
      }
      if (!isCurrent()) {
        return false
      }
      if (layout?.kind === 'phone' && layout !== previousLayout) {
        return false
      }
      if (!restored) {
        drivers.set(ptyId, { kind: 'desktop' })
        if (savedBaseline && phoneFits.savedBaseline(ptyId)) {
          layouts.notifyModeChange(ptyId, 'phone')
        }
        return false
      }
      this.release(ptyId)
      return true
    }
    // A mobile driver without subscribers or override is a stale lock; release without resizing.
    if (drivers.get(ptyId).kind === 'mobile') {
      this.release(ptyId)
      displayModes.holdForDesktopRestore(ptyId)
      return true
    }
    return false
  }

  // Successful take-back clears the input lock and any remaining held-fit banner.
  private release(ptyId: string): void {
    this.parts.drivers.set(ptyId, { kind: 'desktop' })
    this.parts.layouts.releaseHeldFit(ptyId)
  }
}
