import type { RuntimeTerminalDriverState } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { clampTerminalViewport } from '#shared/terminal/viewport/terminal-viewport'
import type { RuntimeTerminalDriverController } from '../driver/runtime-terminal-driver-controller'
import type { DesktopTakeBack } from './desktop-take-back'
import type { MobileDisplayModes } from './mobile-display-modes'
import { pickMostRecentActor } from './mobile-subscriber-picks'
import type { PhoneFitMemory } from './phone-fit-memory'
import type { PhoneTerminalFit } from './phone-terminal-fit'
import type { PhoneViewer, PhoneViewers } from './phone-viewers'
import type { RemoteDesktopTerminalFloor } from './remote-desktop-terminal-floor'
import type { TerminalLayouts } from './terminal-layouts'
import type { TerminalSizeHost } from './terminal-size-host'
import type { TerminalSizeRecords } from './terminal-size-records'

type PhoneTerminalFloorParts = {
  records: TerminalSizeRecords
  phones: PhoneViewers
  phoneFits: PhoneFitMemory
  layouts: TerminalLayouts
  drivers: RuntimeTerminalDriverController
  remoteDesktops: RemoteDesktopTerminalFloor
  displayModes: MobileDisplayModes
  desktopTakeBack: DesktopTakeBack
  phoneFit: PhoneTerminalFit
}

/** Moves a terminal between its desktop size and the size of the phone acting on it. */
export class PhoneTerminalFloor {
  private readonly lastClaim = new WeakMap<Map<string, PhoneViewer>, string>()

  constructor(
    private readonly host: Pick<TerminalSizeHost, 'getTerminalSize'>,
    private readonly parts: PhoneTerminalFloorParts
  ) {}

  // Apply the most recent actor's viewport and earliest valid restore baseline; return whether no fit override remains, including failed-restore rollback (#7588).
  async applyDisplayMode(ptyId: string, actorId?: string): Promise<boolean> {
    const { records, phones, phoneFits, layouts, displayModes, desktopTakeBack, phoneFit } =
      this.parts
    const mode = displayModes.get(ptyId)
    const inner = phones.subscribers.get(ptyId)

    if (mode === 'desktop') {
      if (phoneFits.savedBaseline(ptyId)) {
        return desktopTakeBack.reclaim(ptyId)
      }
      // Clear fitted flags for future auto toggles, but retain them for rollback if resize fails.
      const clearedFitSubscribers = inner
        ? [...inner.values()].filter((sub) => sub.wasResizedToPhone)
        : []
      for (const sub of clearedFitSubscribers) {
        sub.wasResizedToPhone = false
      }
      const anyWasResized = clearedFitSubscribers.length > 0
      // Held overrides can outlive all fitted subscriber flags after null-viewport resubscribe; restore from the common baseline resolver (#7588).
      if (
        anyWasResized ||
        records.fitOverrides.has(ptyId) ||
        (records.layouts.get(ptyId)?.kind === 'phone' && records.rendererSizes.has(ptyId))
      ) {
        const restore = layouts.resolveDesktopRestoreTarget(ptyId)
        const result = await layouts.enqueue(ptyId, {
          kind: 'desktop',
          cols: restore.cols,
          rows: restore.rows
        })
        // Failed restore retains the override; re-arm flags so a later finite unsubscribe still schedules restoration (#7588).
        if (!result.ok && records.layouts.get(ptyId)?.kind === 'phone') {
          for (const sub of clearedFitSubscribers) {
            sub.wasResizedToPhone = true
          }
        }
      } else {
        layouts.notifyModeChange(ptyId, mode)
      }
    } else {
      const clientId = actorId ?? (inner && pickMostRecentActor(inner)?.clientId)
      const subscriberRecord = clientId ? inner?.get(clientId) : null
      // A surviving phone can have been fitted before a peer took over the grid.
      if (
        subscriberRecord?.viewport &&
        (!subscriberRecord.wasResizedToPhone ||
          records.fitOverrides.get(ptyId)?.clientId !== subscriberRecord.clientId)
      ) {
        await phoneFit.subscribe(ptyId, subscriberRecord.clientId, subscriberRecord.viewport)
        return !records.fitOverrides.has(ptyId)
      }
      layouts.notifyModeChange(ptyId, mode)
    }
    return !records.fitOverrides.has(ptyId)
  }

  // Mobile gestures reclaim desktop take-back and fit the active viewport; mobile-to-mobile handoffs preserve resize.
  async takeFloor(
    ptyId: string,
    clientId: string,
    previousFloor?: RuntimeTerminalDriverState,
    isCurrent?: () => boolean
  ): Promise<void> {
    const { records, phones, phoneFits, layouts, drivers, remoteDesktops, displayModes } =
      this.parts
    if (!isCurrent) {
      await drivers.beginMobileInputFloor(ptyId, clientId)?.commit()
      return
    }
    const inner = phones.subscribers.get(ptyId)
    const sub = inner?.get(clientId)
    const softLeaver = phones.softLeavers.get(ptyId)
    // Why: native chat pauses terminal output, so its later sends have no
    // subscriber lifecycle that could release a newly-created desktop lock.
    if (!sub && softLeaver?.clientId !== clientId) {
      return
    }
    if (sub) {
      sub.lastActedAt = Date.now()
    }
    const prev = previousFloor ?? drivers.get(ptyId)
    const currentMode = displayModes.get(ptyId)
    const pinnedDesktop = displayModes.isPinnedToDesktop(ptyId)
    // Mobile input clears temporary desktop holds and passive defaults while preserving explicit width choices.
    if (pinnedDesktop) {
      if (phoneFits.savedBaseline(ptyId)) {
        const releaseFreshLayout = records.freshLayouts.acquire(ptyId)
        try {
          await layouts.enqueue(ptyId, remoteDesktops.getDesktopWidthTarget(ptyId))
        } finally {
          releaseFreshLayout()
        }
      } else if (records.layouts.get(ptyId)?.kind === 'phone') {
        await this.applyDisplayMode(ptyId)
      }
    } else if (prev.kind === 'desktop' || currentMode === 'desktop') {
      if (currentMode === 'desktop') {
        displayModes.commit(ptyId, 'auto')
      }
      await this.applyDisplayMode(ptyId, sub?.clientId)
    }
    // Newer input or disconnect can supersede an asynchronous phone-fit.
    if (!isCurrent() || !phones.isPresent(ptyId, clientId)) {
      return
    }
    drivers.set(ptyId, { kind: 'mobile', clientId })
  }

  // Update subscribed viewports inline to avoid banner flashes and recapturing phone-fit restore baselines during resubscribe.
  async updateViewport(
    ptyId: string,
    clientId: string,
    viewport: { cols: number; rows: number },
    claim = false
  ): Promise<{ updated: boolean; applied: boolean }> {
    const { records, phones, drivers, displayModes, phoneFit, layouts } = this.parts
    const inner = phones.subscribers.get(ptyId)
    const sub = inner?.get(clientId)
    if (!inner || !sub) {
      return { updated: false, applied: false }
    }
    const restored = claim && displayModes.releaseDesktopRestoreHold(ptyId)
    const mode = displayModes.get(ptyId)
    if (claim && mode === 'desktop') {
      return { updated: true, applied: false }
    }
    if (restored) {
      const sz = records.rendererSizes.get(ptyId) ?? this.host.getTerminalSize(ptyId)
      sub.previousCols ??= sz?.cols ?? null
      sub.previousRows ??= sz?.rows ?? null
    }
    sub.viewport = viewport
    sub.lastActedAt = Date.now()

    const driver = drivers.get(ptyId)
    if (mode === 'desktop' || (!claim && driver.kind === 'desktop')) {
      return { updated: true, applied: false }
    }
    if (claim) {
      this.lastClaim.set(inner, clientId)
    }
    if (claim && driver.kind === 'mobile' && driver.clientId === clientId) {
      const fit = records.fitOverrides.get(ptyId)
      const size = this.host.getTerminalSize(ptyId)
      if (
        fit?.clientId === clientId &&
        fit.cols === viewport.cols &&
        fit.rows === viewport.rows &&
        size?.cols === viewport.cols &&
        size.rows === viewport.rows &&
        !layouts.hasPendingPhoneFit(ptyId)
      ) {
        return { updated: true, applied: false }
      }
    }
    // A direct claim wins even when two phones acted in the same millisecond.
    const winner = claim ? sub : pickMostRecentActor(inner)
    if (!winner) {
      return { updated: false, applied: false }
    }
    const { cols, rows } = inner.get(winner.clientId)?.viewport ?? viewport
    const choice = displayModes.holdChoice(ptyId)
    const applied = await phoneFit.fit(ptyId, winner.clientId, clampTerminalViewport(cols, rows))
    // Only a still-current claim should ask the phone to resubscribe on failure.
    const retry = !applied && claim && this.shouldRetryClaim(ptyId, inner, sub, choice)
    return { updated: !retry, applied }
  }

  private shouldRetryClaim(
    ptyId: string,
    viewers: Map<string, PhoneViewer>,
    sub: PhoneViewer,
    choice: symbol
  ) {
    return (
      this.lastClaim.get(viewers) === sub.clientId &&
      this.parts.phones.subscribers.get(ptyId)?.get(sub.clientId) === sub &&
      this.parts.displayModes.currentChoice(ptyId) === choice
    )
  }
}
