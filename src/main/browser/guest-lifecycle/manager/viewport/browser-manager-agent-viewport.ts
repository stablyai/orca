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

export type ApplyViewportOptions = {
  errors?: string[]
  keepUserAgent?: boolean
  metricsOnly?: boolean
  /** Transient sizes leave the held preset's mobile identity unchanged. */
  identityPreset?: BrowserViewportOverride | null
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
    const remote = remoteCliBrowserScopeWorkspaceId() !== undefined
    const recordRequest = (): void => {
      const previous = this.viewportPresetByTabId.get(browserTabId)
      if (expectedWebContentsId !== undefined) {
        // Publish remote intent only after the last authorization check.
        const prior = previous?.guestWebContentsId === expectedWebContentsId ? previous : undefined
        this.viewportPresetByTabId.set(browserTabId, {
          guestWebContentsId: expectedWebContentsId,
          requested: remote ? (prior?.requested ?? null) : override,
          applied: prior?.applied ?? null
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
    if (!remote) {
      recordRequest()
    }
    return this.enqueueAgentViewport(browserTabId, expectedWebContentsId, () => {
      if (remote) {
        if (this.webContentsIdByTabId.get(browserTabId) !== expectedWebContentsId) {
          options?.errors?.push('The page was replaced or closed')
          return Promise.resolve(false)
        }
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

  private enqueueAgentViewport(
    browserTabId: string,
    guestId: number | undefined,
    apply: () => Promise<boolean>
  ): Promise<boolean> {
    if (remoteCliBrowserScopeWorkspaceId() === undefined) {
      return this.enqueueViewportOp(browserTabId, apply)
    }
    return this.enqueueViewportOp(browserTabId, async () => {
      assertRemoteCliBrowserAccess(guestId)
      const previous = this.viewportPresetByTabId.get(browserTabId)
      try {
        return await apply()
      } catch (error) {
        // Revocation can race a successful CDP write. Restore the prior size before releasing the queue.
        try {
          assertRemoteCliBrowserAccess(guestId)
        } catch {
          if (guestId !== undefined && this.webContentsIdByTabId.get(browserTabId) === guestId) {
            const prior = previous?.guestWebContentsId === guestId ? previous : null
            const held = this.agentViewportByTabId.get(browserTabId)
            const transient = this.transientAgentViewportTabIds.has(browserTabId)
            await runOutsideRemoteCliBrowserScope(() =>
              this.doSetViewportOverrideImpl(browserTabId, prior?.requested ?? null, guestId, {
                keepUserAgent: held?.keepUserAgent,
                identityPreset: transient ? (held?.override ?? prior?.applied ?? null) : undefined
              })
            )
          }
        }
        throw error
      }
    })
  }

  protected abstract doSetViewportOverrideImpl(
    browserTabId: string,
    override: BrowserViewportOverride | null,
    expectedWebContentsId: number | undefined,
    options?: ApplyViewportOptions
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
        // A failed or revoked request can leave the original preset in place without its device UA.
        if (userAgentCleared && this.agentViewportByTabId.get(browserTabId) === previousHeld) {
          this.agentViewportByTabId.set(browserTabId, { ...previousHeld, keepUserAgent: false })
        }
      } else if (keepUserAgent && source === 'agent') {
        this.cdpUserAgentOverrideStateByGuestId.delete(guest.id)
      }
    }
    assertRemoteCliBrowserAccess(expectedWebContentsId)
    const effective = held?.override ?? requested
    const applied = await this.doSetViewportOverrideImpl(
      browserTabId,
      effective,
      expectedWebContentsId,
      { errors: options.errors, keepUserAgent }
    )
    assertRemoteCliBrowserAccess(expectedWebContentsId)
    const currentGuest = this.webContentsIdByTabId.get(browserTabId) === expectedWebContentsId
    if (source === 'user' || (source === 'reset' && currentGuest)) {
      this.setHeldAgentViewport(browserTabId, null)
      if (this.transientAgentViewportTabIds.delete(browserTabId)) {
        this.sendHeldAgentViewport(browserTabId, null)
      }
    }
    if (!currentGuest) {
      return false
    }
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
      if (this.transientAgentViewportTabIds.delete(browserTabId) || held) {
        this.sendHeldAgentViewport(browserTabId, held?.override ?? null)
      }
    }
    if (applied && source === 'agent' && requested && guest && !guest.isDestroyed()) {
      this.transientAgentViewportTabIds.delete(browserTabId)
      this.setHeldAgentViewport(browserTabId, {
        override: requested,
        session: guest.session,
        keepUserAgent
      })
    }
    return applied && (userAgentCleared || source !== 'reset' || effective?.mobile === true)
  }

  /** An older caller's size (no `hold`): shown and pannable until the page's next load, as before. */
  applyTransientAgentViewport(
    browserTabId: string,
    guestWebContentsId: number,
    override: BrowserViewportOverride,
    apply: () => Promise<void>
  ): Promise<boolean> {
    return this.enqueueAgentViewport(browserTabId, guestWebContentsId, async () => {
      const current = (): boolean =>
        this.webContentsIdByTabId.get(browserTabId) === guestWebContentsId
      if (!current()) {
        return false
      }
      await apply()
      assertRemoteCliBrowserAccess(guestWebContentsId)
      if (!current()) {
        return false
      }
      const previous = this.viewportPresetByTabId.get(browserTabId)
      this.viewportPresetByTabId.set(browserTabId, {
        guestWebContentsId,
        requested: override,
        applied: previous?.guestWebContentsId === guestWebContentsId ? previous.applied : null
      })
      this.transientAgentViewportTabIds.add(browserTabId)
      this.sendHeldAgentViewport(browserTabId, override)
      return true
    })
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
