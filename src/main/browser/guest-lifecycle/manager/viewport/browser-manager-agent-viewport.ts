import { webContents } from 'electron'
import type { BrowserViewportOverride } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { onElectronDebuggerLeaseDetached } from '../../../cdp/debugger/electron-debugger-lease'
import {
  remoteCliBrowserScopeWorkspaceId,
  runOutsideRemoteCliBrowserScope,
  assertRemoteCliBrowserAccess
} from '../../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { sendGuestCdpCommand } from '../../../cdp/debugger/guest-cdp-command'
import { BrowserManagerDevTools } from '../devtools/browser-manager-devtools'
import type { HeldAgentViewport } from './browser-manager-viewport-scroll-state'

/** A user pick drops an agent's size, a load keeps it, an agent's holds it, a reset restores the pane's. */
export type BrowserViewportOverrideSource = 'user' | 'load' | 'agent' | 'reset'

export type BrowserViewportOverrideOptions = {
  source?: BrowserViewportOverrideSource
  errors?: string[]
  /** With source 'agent': keep the page's user agent, as `set device` sets its own. */
  keepUserAgent?: boolean
}

export abstract class BrowserManagerAgentViewport extends BrowserManagerDevTools {
  // Electron's 'detach' event also fires while a guest dies; a lease's detach is safe. Process-lifetime.
  protected readonly leaseDetachWatch = onElectronDebuggerLeaseDetached((guest) =>
    this.reapplyViewportSoon(guest.id)
  )

  protected abstract enqueueViewportOp(
    browserTabId: string,
    task: () => Promise<boolean>
  ): Promise<boolean>

  /** Never detach here: other CDP clients, including the agent bridge, would lose their state. */
  async setViewportOverride(
    browserTabId: string,
    requestedOverride: BrowserViewportOverride | null,
    options?: BrowserViewportOverrideOptions
  ): Promise<boolean> {
    const override = this.noteViewportRequest(
      browserTabId,
      requestedOverride,
      options?.source ?? 'user'
    )
    const expectedWebContentsId = this.webContentsIdByTabId.get(browserTabId)
    const recordRequest = (): void => {
      const previous = this.viewportPresetByTabId.get(browserTabId)
      if (expectedWebContentsId !== undefined) {
        // Record intent now for panning; update applied metrics only after CDP accepts them.
        this.viewportPresetByTabId.set(browserTabId, {
          guestWebContentsId: expectedWebContentsId,
          requested: override,
          applied: previous?.guestWebContentsId === expectedWebContentsId ? previous.applied : null
        })
      }
      // Discard stale wheel bounds until the renderer re-reports them; a same-size request never would.
      if (
        previous?.requested?.width !== override?.width ||
        previous?.requested?.height !== override?.height
      ) {
        this.viewportScrollStateByTabId.delete(browserTabId)
      }
    }
    const remote = remoteCliBrowserScopeWorkspaceId() !== undefined
    if (!remote) {
      recordRequest()
    }
    return this.enqueueViewportOp(browserTabId, () => {
      if (remote) {
        // The SSH host can detach while this request waits behind a local viewport operation.
        assertRemoteCliBrowserAccess(expectedWebContentsId)
        recordRequest()
      }
      return this.runViewportRequest(
        browserTabId,
        requestedOverride,
        expectedWebContentsId,
        options
      )
    })
  }

  protected abstract doSetViewportOverrideImpl(
    browserTabId: string,
    override: BrowserViewportOverride | null,
    expectedWebContentsId: number | undefined,
    options?: { errors?: string[]; keepUserAgent?: boolean }
  ): Promise<boolean>

  /** Records the pane's own request and returns the size the page will get, for panning bounds. */
  protected noteViewportRequest(
    browserTabId: string,
    override: BrowserViewportOverride | null,
    source: BrowserViewportOverrideSource
  ): BrowserViewportOverride | null {
    if ((source === 'user' || source === 'load') && this.webContentsIdByTabId.has(browserTabId)) {
      this.paneViewportByTabId.set(browserTabId, override)
    }
    return source === 'load'
      ? (this.currentHeldAgentViewport(browserTabId)?.override ?? override)
      : override
  }

  /** The queued half: resolved when it runs, so a load queued behind an agent's write keeps its size. */
  protected async runViewportRequest(
    browserTabId: string,
    requested: BrowserViewportOverride | null,
    expectedWebContentsId: number | undefined,
    options: BrowserViewportOverrideOptions = {}
  ): Promise<boolean> {
    const source = options.source ?? 'user'
    const guest =
      expectedWebContentsId === undefined ? null : webContents.fromId(expectedWebContentsId)
    const previousHeld = this.agentViewportByTabId.get(browserTabId)
    const held = source === 'load' ? this.currentHeldAgentViewport(browserTabId) : null
    if (source === 'user' || source === 'reset') {
      this.setHeldAgentViewport(browserTabId, null)
      if (this.transientAgentViewportTabIds.delete(browserTabId)) {
        this.sendHeldAgentViewport(browserTabId, null)
      }
    }
    const keepUserAgent =
      source === 'agent' ? options.keepUserAgent === true : held?.keepUserAgent === true
    let userAgentCleared = true
    if (guest && !guest.isDestroyed()) {
      if (previousHeld?.keepUserAgent && !keepUserAgent && source !== 'load') {
        // agent-browser's device user agent outlives the metrics; Orca's own identity takes over again.
        // A destroyed guest or detached debugger already dropped it.
        userAgentCleared =
          (await this.writeCdpUserAgentOverride(guest, { userAgent: '' })) ||
          !this.canOverrideUserAgentOverCdp(guest)
      } else if (keepUserAgent && source === 'agent') {
        this.cdpUserAgentOverrideStateByGuestId.delete(guest.id)
      }
    }
    const effective = held?.override ?? requested
    const applied = await this.doSetViewportOverrideImpl(
      browserTabId,
      effective,
      expectedWebContentsId,
      { errors: options.errors, keepUserAgent }
    )
    const current = this.viewportPresetByTabId.get(browserTabId)
    if (current && current.guestWebContentsId === expectedWebContentsId) {
      const kept = this.agentViewportByTabId.get(browserTabId)?.override ?? null
      const fallback = kept ?? this.paneViewportByTabId.get(browserTabId) ?? null
      this.viewportPresetByTabId.set(browserTabId, {
        ...current,
        requested: applied ? effective : fallback
      })
    }
    // A reloaded renderer's mirror catches up here; an older caller's size ends at this load.
    if (source === 'load') {
      if (held || this.transientAgentViewportTabIds.delete(browserTabId)) {
        this.sendHeldAgentViewport(browserTabId, held?.override ?? null)
      }
    }
    if (applied && source === 'agent' && requested && guest && !guest.isDestroyed()) {
      this.setHeldAgentViewport(browserTabId, {
        override: requested,
        session: guest.session,
        keepUserAgent
      })
    }
    return applied && (userAgentCleared || source !== 'reset' || effective?.mobile === true)
  }

  /** An older caller's size (no `hold`): shown and pannable until the page's next load, as before. */
  showAgentViewportInPane(guestWebContentsId: number, override: BrowserViewportOverride): void {
    const browserTabId = this.resolveBrowserTabIdForGuestWebContentsId(guestWebContentsId)
    if (!browserTabId) {
      return
    }
    const previous = this.viewportPresetByTabId.get(browserTabId)
    this.viewportPresetByTabId.set(browserTabId, {
      guestWebContentsId,
      requested: override,
      applied: previous?.guestWebContentsId === guestWebContentsId ? previous.applied : null
    })
    this.transientAgentViewportTabIds.add(browserTabId)
    this.sendHeldAgentViewport(browserTabId, override)
  }

  /** Drops an agent's size and restores the pane's own request in one queued op. */
  resetAgentViewport(browserTabId: string, errors?: string[]): Promise<boolean> {
    const paneOverride = this.paneViewportByTabId.get(browserTabId) ?? null
    return this.setViewportOverride(browserTabId, paneOverride, { source: 'reset', errors })
  }

  /** The held size, unless the page's guest moved to another session since the agent set it. */
  protected currentHeldAgentViewport(browserTabId: string): HeldAgentViewport | null {
    const held = this.agentViewportByTabId.get(browserTabId) ?? null
    const guestId = this.webContentsIdByTabId.get(browserTabId)
    const guest = guestId === undefined ? undefined : webContents.fromId(guestId)
    if (held && guest && !guest.isDestroyed() && guest.session !== held.session) {
      this.setHeldAgentViewport(browserTabId, null)
      return null
    }
    return held
  }

  protected override onOffscreenGuestRegistered(_browserTabId: string, guestId: number): void {
    this.reapplyViewportSoon(guestId)
  }

  /** Puts a held size or pane preset back after Orca dropped it, once the guest is settled. */
  private reapplyViewportSoon(guestId: number): void {
    setImmediate(() =>
      runOutsideRemoteCliBrowserScope(() => {
        const browserTabId = this.tabIdByWebContentsId.get(guestId)
        if (!browserTabId || this.webContentsIdByTabId.get(browserTabId) !== guestId) {
          return
        }
        const guest = webContents.fromId(guestId)
        if (!guest || guest.isDestroyed() || guest.isCrashed()) {
          return
        }
        const paneOverride = this.paneViewportByTabId.get(browserTabId) ?? null
        const held = this.currentHeldAgentViewport(browserTabId)
        if (!held && !paneOverride) {
          return
        }
        if (held?.keepUserAgent) {
          // The device user agent went with the old CDP session; Orca's mobile identity stands in.
          this.agentViewportByTabId.set(browserTabId, { ...held, keepUserAgent: false })
        }
        void this.setViewportOverride(browserTabId, paneOverride, { source: 'load' })
          .then((applied) => {
            const now = this.agentViewportByTabId.get(browserTabId)
            if (applied && now && !guest.isDestroyed() && guest.isOffscreen()) {
              const { width, height } = now.override
              return sendGuestCdpCommand(guest, 'Emulation.setVisibleSize', { width, height })
            }
            return undefined
          })
          .catch(() => {})
      })
    )
  }
}
