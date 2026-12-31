import type { WebContents } from 'electron'
import {
  buildCdpEmulatedMediaFeatures,
  formatBrowserSetMediaResult,
  hasAnyBrowserMediaEmulation,
  mergeBrowserMediaEmulation,
  parseBrowserSetMediaInput,
  parseBrowserSetTimezoneInput,
  type BrowserMediaColorScheme,
  type BrowserMediaEmulationState,
  type BrowserSetMediaInput,
  type BrowserSetMediaResult,
  type BrowserSetTimezoneInput,
  type BrowserSetTimezoneResult
} from '#shared/browser/automation/browser-page-emulation'
import { errorMessage } from '#shared/errors/error-message'
import { BrowserError } from '../../browser-error'
import {
  acquireElectronDebugger,
  type ElectronDebuggerLease
} from '../debugger/electron-debugger-lease'
import { sendGuestCdpCommand } from '../debugger/guest-cdp-command'
import { runDebuggerCommandWithTimeout } from '../screencast/browser-screencast-debugger-command'

export type BrowserEmulationGuest = {
  readonly id: number
  isDestroyed(): boolean
  isOffscreen?: () => boolean
  on(event: 'destroyed', listener: () => void): unknown
  once(event: 'destroyed', listener: () => void): unknown
  off(event: 'destroyed', listener: () => void): unknown
  readonly debugger: {
    isAttached(): boolean
    attach(protocolVersion?: string): void
    detach(): void
    sendCommand(method: string, commandParams?: Record<string, unknown>): Promise<unknown>
    on(event: 'detach', listener: () => void): void
    off(event: 'detach', listener: () => void): void
  }
}

type BrowserPageEmulationDeps<G extends BrowserEmulationGuest> = {
  acquireDebugger: (guest: G) => ElectronDebuggerLease
  sendCommand: (guest: G, method: string, params: Record<string, unknown>) => Promise<unknown>
}

type PageEmulationOverrides = {
  media: BrowserMediaEmulationState
  timezone?: string
}

type GuestEmulationState<G extends BrowserEmulationGuest> = {
  guest: G
  browserPageId?: string
  siteColorScheme?: BrowserMediaColorScheme
  /** True once a site color scheme was applied so leaving the site sends a clear. */
  siteColorSchemeStanding: boolean
  /** Fallback overrides for guests without a registered browserPageId (e.g. popups). */
  guestOverrides: PageEmulationOverrides
  lease: ElectronDebuggerLease | null
  stopWatchingDetach: (() => void) | null
  stopWatchingDestroy: (() => void) | null
  tail: Promise<void> | null
  needsReapply: boolean
}

function hasAutomationOverrides(overrides: PageEmulationOverrides): boolean {
  return hasAnyBrowserMediaEmulation(overrides.media) || overrides.timezone !== undefined
}

function toCdpError(error: unknown): BrowserError {
  if (error instanceof BrowserError) {
    return error
  }
  return new BrowserError('browser_cdp_error', errorMessage(error))
}

function defaultElectronDeps(): BrowserPageEmulationDeps<WebContents> {
  return {
    acquireDebugger: (guest) => acquireElectronDebugger(guest),
    sendCommand: (guest, method, params) =>
      runDebuggerCommandWithTimeout(method, () => sendGuestCdpCommand(guest, method, params))
  }
}

/** Coordinates per-page media and time zone CDP overrides and composes them with site color schemes. */
export class BrowserPageEmulation<G extends BrowserEmulationGuest = WebContents> {
  private readonly guests = new Map<number, GuestEmulationState<G>>()
  private readonly pageOverrides = new Map<string, PageEmulationOverrides>()
  private readonly deps: BrowserPageEmulationDeps<G>

  constructor(deps: BrowserPageEmulationDeps<G>) {
    this.deps = deps
  }

  setMedia(
    guest: G,
    input: BrowserSetMediaInput,
    browserPageId?: string
  ): Promise<BrowserSetMediaResult> {
    const parsed = parseBrowserSetMediaInput(input)
    if (!parsed.ok) {
      return Promise.reject(new BrowserError('invalid_argument', parsed.message))
    }
    const entry = this.getOrCreateGuest(guest, browserPageId)
    return this.enqueue(entry, async () => {
      if (!this.isCurrentEntry(entry)) {
        this.releaseLease(entry)
        throw new BrowserError('browser_tab_not_found', 'Browser page is no longer available')
      }
      const overrides = this.readOverrides(entry)
      const nextMedia = mergeBrowserMediaEmulation(overrides.media, parsed.patch)
      const hadLease = entry.lease !== null
      const needsWrite =
        entry.guest.debugger.isAttached() ||
        hasAnyBrowserMediaEmulation(nextMedia) ||
        hasAnyBrowserMediaEmulation(overrides.media) ||
        entry.siteColorScheme !== undefined ||
        entry.siteColorSchemeStanding
      if (needsWrite) {
        this.ensureLeaseOrThrow(entry)
        const features = buildCdpEmulatedMediaFeatures(nextMedia, entry.siteColorScheme)
        try {
          await this.deps.sendCommand(entry.guest, 'Emulation.setEmulatedMedia', { features })
        } catch (error) {
          if (!this.isCurrentEntry(entry)) {
            this.releaseLease(entry)
            throw new BrowserError('browser_tab_not_found', 'Browser page is no longer available')
          }
          if (!hadLease && !this.needsLease(entry)) {
            this.releaseLease(entry)
          }
          throw toCdpError(error)
        }
      }
      if (!this.isCurrentEntry(entry)) {
        this.releaseLease(entry)
        throw new BrowserError('browser_tab_not_found', 'Browser page is no longer available')
      }
      // Commit only after CDP acknowledges the write and while this entry still owns the guest.
      this.commitOverrides(entry, { media: nextMedia, timezone: overrides.timezone })
      this.syncLease(entry)
      return formatBrowserSetMediaResult(nextMedia, parsed.patch.resetAll)
    })
  }

  setTimezone(
    guest: G,
    input: BrowserSetTimezoneInput,
    browserPageId?: string
  ): Promise<BrowserSetTimezoneResult> {
    const parsed = parseBrowserSetTimezoneInput(input)
    if (!parsed.ok) {
      return Promise.reject(new BrowserError('invalid_argument', parsed.message))
    }
    const entry = this.getOrCreateGuest(guest, browserPageId)
    return this.enqueue(entry, async () => {
      if (!this.isCurrentEntry(entry)) {
        this.releaseLease(entry)
        throw new BrowserError('browser_tab_not_found', 'Browser page is no longer available')
      }
      const overrides = this.readOverrides(entry)
      const nextTimezone = parsed.timezone ?? undefined
      const hadLease = entry.lease !== null
      this.ensureLeaseOrThrow(entry)
      try {
        await this.deps.sendCommand(entry.guest, 'Emulation.setTimezoneOverride', {
          timezoneId: nextTimezone ?? ''
        })
      } catch (error) {
        if (!this.isCurrentEntry(entry)) {
          this.releaseLease(entry)
          throw new BrowserError('browser_tab_not_found', 'Browser page is no longer available')
        }
        if (!hadLease && !this.needsLease(entry)) {
          this.releaseLease(entry)
        }
        throw toCdpError(error)
      }
      if (!this.isCurrentEntry(entry)) {
        this.releaseLease(entry)
        throw new BrowserError('browser_tab_not_found', 'Browser page is no longer available')
      }
      this.commitOverrides(entry, { media: overrides.media, timezone: nextTimezone })
      this.syncLease(entry)
      return nextTimezone ? { timezone: nextTimezone } : { reset: true }
    })
  }

  /** Serialized with automation media writes; runs synchronously when idle for pre-script document start. */
  applySiteColorScheme(guest: G, colorScheme: BrowserMediaColorScheme | undefined): void {
    if (guest.isDestroyed()) {
      return
    }
    const existing = this.guests.get(guest.id)
    if (!colorScheme && !existing?.siteColorSchemeStanding && !existing?.tail) {
      if (existing) {
        existing.siteColorScheme = undefined
      }
      return
    }
    const entry = existing ?? this.getOrCreateGuest(guest)
    void this.enqueue(entry, async () => {
      if (!this.isCurrentEntry(entry)) {
        this.releaseLease(entry)
        return
      }
      entry.siteColorScheme = colorScheme
      const overrides = this.readOverrides(entry)
      if (
        !colorScheme &&
        !entry.siteColorSchemeStanding &&
        !hasAnyBrowserMediaEmulation(overrides.media)
      ) {
        return
      }
      if (!this.tryEnsureLease(entry)) {
        entry.needsReapply = hasAutomationOverrides(overrides)
        return
      }
      entry.siteColorSchemeStanding = colorScheme !== undefined
      const features = buildCdpEmulatedMediaFeatures(overrides.media, colorScheme)
      try {
        await this.deps.sendCommand(entry.guest, 'Emulation.setEmulatedMedia', { features })
        if (!this.isCurrentEntry(entry)) {
          this.releaseLease(entry)
          return
        }
        this.syncLease(entry)
      } catch (error) {
        console.warn('[browser-site-display] failed to set the page color scheme', {
          guestWebContentsId: entry.guest.id,
          error: errorMessage(error)
        })
      }
    })
  }

  async onGuestRegistered(guest: G, browserPageId: string): Promise<void> {
    if (guest.isDestroyed()) {
      return
    }
    for (const [guestId, existing] of this.guests) {
      if (guestId !== guest.id && existing.browserPageId === browserPageId) {
        this.onGuestRetired(guestId)
      }
    }
    const entry = this.getOrCreateGuest(guest, browserPageId)
    const overrides = this.pageOverrides.get(browserPageId)
    if (!overrides || !hasAutomationOverrides(overrides)) {
      return
    }
    await this.reapplyCommittedOverrides(entry)
  }

  async onMainFrameNavigationCommitted(guest: G): Promise<void> {
    const entry = this.guests.get(guest.id)
    if (!entry || entry.guest.isDestroyed()) {
      return
    }
    const overrides = this.readOverrides(entry)
    if (!hasAutomationOverrides(overrides)) {
      return
    }
    if (!entry.needsReapply && entry.guest.debugger.isAttached()) {
      return
    }
    await this.reapplyCommittedOverrides(entry)
  }

  onGuestRetired(guestId: number): void {
    const entry = this.guests.get(guestId)
    if (!entry) {
      return
    }
    this.guests.delete(guestId)
    this.releaseLease(entry)
    this.stopDestroyWatch(entry)
  }

  onPageClosed(browserPageId: string): void {
    this.pageOverrides.delete(browserPageId)
    for (const entry of this.guests.values()) {
      if (entry.browserPageId !== browserPageId) {
        continue
      }
      entry.guestOverrides = { media: {} }
      entry.needsReapply = false
      this.syncLease(entry)
    }
  }

  clear(): void {
    this.pageOverrides.clear()
    for (const entry of this.guests.values()) {
      this.releaseLease(entry)
      this.stopDestroyWatch(entry)
    }
    this.guests.clear()
  }

  private reapplyCommittedOverrides(entry: GuestEmulationState<G>): Promise<void> {
    return this.enqueue(entry, async () => {
      if (!this.isCurrentEntry(entry)) {
        this.releaseLease(entry)
        return
      }
      const overrides = this.readOverrides(entry)
      if (!hasAutomationOverrides(overrides)) {
        entry.needsReapply = false
        return
      }
      if (!this.tryEnsureLease(entry)) {
        entry.needsReapply = true
        return
      }
      let allApplied = true
      if (hasAnyBrowserMediaEmulation(overrides.media)) {
        const features = buildCdpEmulatedMediaFeatures(overrides.media, entry.siteColorScheme)
        try {
          await this.deps.sendCommand(entry.guest, 'Emulation.setEmulatedMedia', { features })
        } catch (error) {
          allApplied = false
          console.warn('[browser-emulation] failed to reapply emulated media', {
            guestWebContentsId: entry.guest.id,
            error: errorMessage(error)
          })
        }
        if (!this.isCurrentEntry(entry)) {
          this.releaseLease(entry)
          return
        }
      }
      if (overrides.timezone !== undefined) {
        try {
          await this.deps.sendCommand(entry.guest, 'Emulation.setTimezoneOverride', {
            timezoneId: overrides.timezone
          })
        } catch (error) {
          allApplied = false
          console.warn('[browser-emulation] failed to reapply timezone override', {
            guestWebContentsId: entry.guest.id,
            error: errorMessage(error)
          })
        }
        if (!this.isCurrentEntry(entry)) {
          this.releaseLease(entry)
          return
        }
      }
      entry.needsReapply = !allApplied
    })
  }

  private isCurrentEntry(entry: GuestEmulationState<G>): boolean {
    return this.guests.get(entry.guest.id) === entry && !entry.guest.isDestroyed()
  }

  private getOrCreateGuest(guest: G, browserPageId?: string): GuestEmulationState<G> {
    const existing = this.guests.get(guest.id)
    if (existing) {
      if (browserPageId) {
        existing.browserPageId = browserPageId
      }
      return existing
    }
    const onDestroyed = (): void => {
      this.onGuestRetired(guest.id)
    }
    guest.once('destroyed', onDestroyed)
    const entry: GuestEmulationState<G> = {
      guest,
      browserPageId,
      siteColorScheme: undefined,
      siteColorSchemeStanding: false,
      guestOverrides: { media: {} },
      lease: null,
      stopWatchingDetach: null,
      stopWatchingDestroy: () => {
        try {
          guest.off('destroyed', onDestroyed)
        } catch {
          // The guest may already be destroyed.
        }
      },
      tail: null,
      needsReapply: false
    }
    this.guests.set(guest.id, entry)
    return entry
  }

  private readOverrides(entry: GuestEmulationState<G>): PageEmulationOverrides {
    if (entry.browserPageId) {
      return this.pageOverrides.get(entry.browserPageId) ?? { media: {} }
    }
    return entry.guestOverrides
  }

  private commitOverrides(entry: GuestEmulationState<G>, next: PageEmulationOverrides): void {
    if (entry.browserPageId) {
      if (hasAutomationOverrides(next)) {
        this.pageOverrides.set(entry.browserPageId, next)
      } else {
        this.pageOverrides.delete(entry.browserPageId)
      }
    } else {
      entry.guestOverrides = next
    }
  }

  private needsLease(entry: GuestEmulationState<G>): boolean {
    return entry.siteColorScheme !== undefined || hasAutomationOverrides(this.readOverrides(entry))
  }

  private syncLease(entry: GuestEmulationState<G>): void {
    if (!this.needsLease(entry)) {
      this.releaseLease(entry)
    }
  }

  private ensureLeaseOrThrow(entry: GuestEmulationState<G>): void {
    if (entry.lease && entry.guest.debugger.isAttached()) {
      return
    }
    this.releaseLease(entry)
    let lease: ElectronDebuggerLease
    try {
      lease = this.deps.acquireDebugger(entry.guest)
    } catch {
      throw new BrowserError(
        'browser_cdp_error',
        'Could not attach debugger. DevTools may already be open for this tab.'
      )
    }
    this.bindLease(entry, lease)
  }

  private tryEnsureLease(entry: GuestEmulationState<G>): boolean {
    if (entry.lease && entry.guest.debugger.isAttached()) {
      return true
    }
    this.releaseLease(entry)
    let lease: ElectronDebuggerLease
    try {
      lease = this.deps.acquireDebugger(entry.guest)
    } catch (error) {
      console.warn('[browser-emulation] could not attach debugger for page emulation', {
        guestWebContentsId: entry.guest.id,
        error: errorMessage(error)
      })
      return false
    }
    this.bindLease(entry, lease)
    return true
  }

  private bindLease(entry: GuestEmulationState<G>, lease: ElectronDebuggerLease): void {
    const onDetach = (): void => {
      if (entry.lease !== lease) {
        return
      }
      this.releaseLease(entry)
      entry.siteColorSchemeStanding = false
      entry.needsReapply = hasAutomationOverrides(this.readOverrides(entry))
    }
    entry.guest.debugger.on('detach', onDetach)
    entry.lease = lease
    entry.stopWatchingDetach = () => {
      try {
        entry.guest.debugger.off('detach', onDetach)
      } catch {
        // The guest may already be destroyed.
      }
    }
  }

  private releaseLease(entry: GuestEmulationState<G>): void {
    const lease = entry.lease
    const stopWatchingDetach = entry.stopWatchingDetach
    entry.lease = null
    entry.stopWatchingDetach = null
    try {
      stopWatchingDetach?.()
    } finally {
      try {
        lease?.release()
      } catch {
        // The guest may already be destroyed.
      }
    }
  }

  private stopDestroyWatch(entry: GuestEmulationState<G>): void {
    const stop = entry.stopWatchingDestroy
    entry.stopWatchingDestroy = null
    stop?.()
  }

  private enqueue<T>(entry: GuestEmulationState<G>, task: () => Promise<T>): Promise<T> {
    // Run immediately when idle so pre-script document-start color schemes incur no microtask delay.
    const current = entry.tail ? entry.tail.then(task) : task()
    const settled = current.then(
      () => undefined,
      () => undefined
    )
    entry.tail = settled
    void settled.finally(() => {
      if (entry.tail === settled) {
        entry.tail = null
      }
    })
    return current
  }
}

export const browserPageEmulation = new BrowserPageEmulation(defaultElectronDeps())
