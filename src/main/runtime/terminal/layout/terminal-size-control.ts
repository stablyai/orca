import type { RuntimeTerminalDriverController } from '../driver/runtime-terminal-driver-controller'
import { DesktopPaneSizes } from './desktop-pane-sizes'
import { DesktopTakeBack } from './desktop-take-back'
import type { MobileDisplayModes } from './mobile-display-modes'
import { PhoneFitMemory } from './phone-fit-memory'
import { PhoneTerminalDepartures } from './phone-terminal-departures'
import { PhoneTerminalFit } from './phone-terminal-fit'
import { PhoneTerminalFloor } from './phone-terminal-floor'
import { PhoneViewers } from './phone-viewers'
import type { RemoteDesktopTerminalFloor } from './remote-desktop-terminal-floor'
import { TerminalLayouts } from './terminal-layouts'
import { TerminalSizeEvents } from './terminal-size-events'
import type { TerminalSizeHost } from './terminal-size-host'
import { TerminalSizeRecords } from './terminal-size-records'

/** Which devices act on each terminal, and how phones and shared hosts size it. */
type TerminalFloors = {
  drivers: RuntimeTerminalDriverController
  remoteDesktops: RemoteDesktopTerminalFloor
  displayModes: MobileDisplayModes
}

/**
 * Decides each terminal's size among the desktop pane, the phones and the paired desktops showing it.
 * One field on the runtime; its parts share the records and reach each other only here.
 */
export class TerminalSizeControl {
  readonly records = new TerminalSizeRecords()
  readonly phones = new PhoneViewers()
  readonly events = new TerminalSizeEvents()
  readonly phoneFits: PhoneFitMemory
  readonly layouts: TerminalLayouts
  readonly desktopPanes: DesktopPaneSizes
  readonly desktopTakeBack: DesktopTakeBack
  readonly phoneFit: PhoneTerminalFit
  readonly phoneFloor: PhoneTerminalFloor
  readonly phoneDepartures: PhoneTerminalDepartures

  constructor(host: TerminalSizeHost, floors: TerminalFloors) {
    const { records, phones, events } = this
    this.phoneFits = new PhoneFitMemory(host, records, phones)
    const phoneFits = this.phoneFits
    this.layouts = new TerminalLayouts(host, { ...floors, records, phones, phoneFits, events })
    const parts = { ...floors, records, phones, phoneFits, layouts: this.layouts }
    this.desktopPanes = new DesktopPaneSizes(host, parts)
    this.desktopTakeBack = new DesktopTakeBack(parts)
    this.phoneFit = new PhoneTerminalFit(host, parts)
    this.phoneFloor = new PhoneTerminalFloor(host, {
      ...parts,
      desktopTakeBack: this.desktopTakeBack,
      phoneFit: this.phoneFit
    })
    this.phoneDepartures = new PhoneTerminalDepartures(host, {
      ...parts,
      phoneFloor: this.phoneFloor
    })
  }

  /** The terminal ended: its layout goes first, so queued work settles as exited. */
  dropLayouts(ptyId: string): void {
    this.layouts.drop(ptyId)
    this.phoneFits.forget(ptyId)
  }
}
