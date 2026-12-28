import { webContents } from 'electron'
import type { BrowserViewportOverride } from '#shared/browser/workspaces/browser-workspace-types'
import { onElectronDebuggerLeaseDetached } from '../../../cdp/debugger/electron-debugger-lease'
import {
  remoteCliBrowserScopeWorkspaceId,
  runOutsideRemoteCliBrowserScope,
  assertRemoteCliBrowserAccess
} from '../../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { sendGuestCdpCommand } from '../../../cdp/debugger/guest-cdp-command'
import * as cdp from '../../../cdp/debugger/guest-cdp-metrics'
import type { BrowserTabUserAgents } from '../navigation/browser-tab-user-agents'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'
import type { BrowserRevertibleViewportOps } from './browser-revertible-viewport-ops'
import type { BrowserViewportEmulation } from './browser-viewport-emulation'
import type {
  HeldAgentViewport,
  BrowserViewportOverrideOptions,
  BrowserViewportOverrideSource,
  BrowserViewportRecords
} from './browser-viewport-records'

/** Decides which size a page gets: the pane's request, an agent's held or transient one, or a restore. */
export class BrowserPageViewports {
  constructor(
    private readonly guests: Pick<BrowserGuestLookup, 'guestIdByPageId' | 'pageIdByGuestId'>,
    private readonly records: Pick<
      BrowserViewportRecords,
      | 'preset'
      | 'agentViewport'
      | 'paneViewport'
      | 'setPaneViewport'
      | 'hasTransient'
      | 'markTransient'
      | 'endTransient'
      | 'dropKeptUserAgent'
      | 'setRequested'
      | 'setHeldAgentViewport'
      | 'sendHeldAgentViewport'
      | 'recordViewport'
      | 'recordTransientViewport'
    >,
    private readonly emulation: Pick<BrowserViewportEmulation, 'apply'>,
    private readonly ops: Pick<BrowserRevertibleViewportOps, 'enqueue'>,
    private readonly userAgents: Pick<BrowserTabUserAgents, 'write' | 'canWrite' | 'forgetOverride'>
  ) {
    // Electron's 'detach' event also fires while a guest dies; a lease's detach is safe. Process-lifetime.
    onElectronDebuggerLeaseDetached((guest) => this.reapplyViewportSoon(guest.id))
  }

  /** Never detach here: other CDP clients, including the agent bridge, would lose their state. */
  async setViewportOverride(
    browserTabId: string,
    requested: BrowserViewportOverride | null,
    options?: BrowserViewportOverrideOptions
  ): Promise<boolean> {
    const override = this.noteViewportRequest(browserTabId, requested, options?.source ?? 'user')
    const guestId = this.guests.guestIdByPageId.get(browserTabId)
    const remote = remoteCliBrowserScopeWorkspaceId() !== undefined
    if (!remote) {
      this.records.recordViewport(browserTabId, override, remote, guestId)
    }
    return this.ops.enqueue(browserTabId, guestId, (attempt) => {
      if (remote) {
        if (this.guests.guestIdByPageId.get(browserTabId) !== guestId) {
          options?.errors?.push('The page was replaced or closed')
          return Promise.resolve(false)
        }
        this.records.recordViewport(browserTabId, override, remote, guestId)
      }
      return this.runViewportRequest(browserTabId, requested, guestId, options, attempt)
    })
  }

  /** An older caller's size (no `hold`): shown and pannable until the page's next load, as before. */
  applyTransientAgentViewport(
    target: { browserPageId: string; webContentsId: number },
    override: BrowserViewportOverride,
    apply: (attempt: cdp.ViewportAttempt) => Promise<void>
  ): Promise<boolean> {
    const { browserPageId: browserTabId, webContentsId: guestWebContentsId } = target
    const run = async (attempt: cdp.ViewportAttempt): Promise<boolean> => {
      const current = (): boolean =>
        this.guests.guestIdByPageId.get(browserTabId) === guestWebContentsId
      if (!current()) {
        return false
      }
      await apply(attempt)
      assertRemoteCliBrowserAccess(guestWebContentsId)
      if (!current()) {
        return false
      }
      this.records.recordTransientViewport(browserTabId, guestWebContentsId, override)
      this.records.markTransient(browserTabId)
      this.records.sendHeldAgentViewport(browserTabId, override)
      return true
    }
    return this.ops.enqueue(browserTabId, guestWebContentsId, run, 'transient')
  }

  /** Drops an agent's size and restores the pane's own request in one queued op. */
  resetAgentViewport(browserTabId: string, errors?: string[]): Promise<boolean> {
    const paneOverride = this.records.paneViewport(browserTabId)
    return this.setViewportOverride(browserTabId, paneOverride, { source: 'reset', errors })
  }

  /** Records the pane's own request and returns the size the page will get, for panning bounds. */
  private noteViewportRequest(
    browserTabId: string,
    override: BrowserViewportOverride | null,
    source: BrowserViewportOverrideSource
  ): BrowserViewportOverride | null {
    if ((source === 'user' || source === 'load') && this.guests.guestIdByPageId.has(browserTabId)) {
      this.records.setPaneViewport(browserTabId, override)
    }
    return source === 'load'
      ? (this.currentHeldAgentViewport(browserTabId)?.override ?? override)
      : override
  }

  /** The queued half: resolved when it runs, so a load queued behind an agent's write keeps its size. */
  private async runViewportRequest(
    browserTabId: string,
    requested: BrowserViewportOverride | null,
    guestId: number | undefined,
    options: BrowserViewportOverrideOptions = {},
    attempt: cdp.ViewportAttempt
  ): Promise<boolean> {
    const source = options.source ?? 'user'
    const guest = guestId === undefined ? null : webContents.fromId(guestId)
    const previousHeld = this.records.agentViewport(browserTabId)
    const held = source === 'load' ? this.currentHeldAgentViewport(browserTabId) : null
    const keepUserAgent =
      source === 'agent' ? options.device !== undefined : held?.keepUserAgent === true
    let userAgentCleared = true
    if (guest && !guest.isDestroyed()) {
      if (previousHeld?.keepUserAgent && !keepUserAgent && source !== 'load') {
        // agent-browser's device user agent outlives the metrics; Orca's own identity takes over again.
        // A destroyed guest or detached debugger already dropped it.
        attempt.identity = cdp.beginViewportSetting(guest, 'identity')
        userAgentCleared =
          (await this.userAgents.write(guest, { userAgent: '' })) ||
          !this.userAgents.canWrite(guest)
      } else if (source === 'agent' && options.device) {
        attempt.device = options.device.live ? 'live' : 'deferred'
        attempt.identity = options.device.identity
        attempt.touch = options.device.live ? cdp.readSettingsEpoch() : undefined
        attempt.mouse = options.device.live ? cdp.readSettingsEpoch() : undefined
        this.userAgents.forgetOverride(guest.id)
      }
      // A rejected replacement can leave the old preset in place without its device UA.
      if (source !== 'load' && previousHeld?.keepUserAgent && userAgentCleared) {
        previousHeld.keepUserAgent = false
        attempt.device ??= 'cleared'
      }
    }
    assertRemoteCliBrowserAccess(guestId)
    const effective = held?.override ?? requested
    const apply = { errors: options.errors, keepUserAgent, attempt }
    const applied = await this.emulation.apply(browserTabId, effective, guestId, apply)
    assertRemoteCliBrowserAccess(guestId)
    const currentGuest = this.guests.guestIdByPageId.get(browserTabId) === guestId
    if (source === 'user' || (source === 'reset' && currentGuest)) {
      this.records.setHeldAgentViewport(browserTabId, null)
      if (this.records.endTransient(browserTabId)) {
        this.records.sendHeldAgentViewport(browserTabId, null)
      }
    }
    if (!currentGuest) {
      return false
    }
    const current = this.records.preset(browserTabId)
    if (current && current.guestWebContentsId === guestId) {
      const kept = this.records.agentViewport(browserTabId)?.override ?? null
      const fallback =
        source === 'agent' && this.records.hasTransient(browserTabId)
          ? current.requested
          : (kept ?? this.records.paneViewport(browserTabId))
      const next = applied ? effective : fallback
      this.records.setRequested(browserTabId, current, next)
    }
    // A reloaded renderer's mirror catches up here; an older caller's size ends at this load.
    if (source === 'load' && (this.records.endTransient(browserTabId) || held)) {
      this.records.sendHeldAgentViewport(browserTabId, held?.override ?? null)
    }
    if (applied && source === 'agent' && requested && guest && !guest.isDestroyed()) {
      this.records.endTransient(browserTabId)
      this.records.setHeldAgentViewport(browserTabId, {
        override: requested,
        session: guest.session,
        keepUserAgent
      })
    }
    return applied && (userAgentCleared || source !== 'reset' || effective?.mobile === true)
  }

  /** The held size, unless the page's guest moved to another session since the agent set it. */
  private currentHeldAgentViewport(browserTabId: string): HeldAgentViewport | null {
    const held = this.records.agentViewport(browserTabId) ?? null
    const guestId = this.guests.guestIdByPageId.get(browserTabId)
    const guest = guestId === undefined ? undefined : webContents.fromId(guestId)
    if (held && guest && !guest.isDestroyed() && guest.session !== held.session) {
      this.records.setHeldAgentViewport(browserTabId, null)
      return null
    }
    return held
  }

  /** Puts a held size or pane preset back after Orca dropped it, once the guest is settled. */
  reapplyViewportSoon(guestId: number): void {
    setImmediate(() =>
      runOutsideRemoteCliBrowserScope(() => {
        const browserTabId = this.guests.pageIdByGuestId.get(guestId)
        if (!browserTabId || this.guests.guestIdByPageId.get(browserTabId) !== guestId) {
          return
        }
        const guest = webContents.fromId(guestId)
        if (!guest || guest.isDestroyed() || guest.isCrashed()) {
          return
        }
        const paneOverride = this.records.paneViewport(browserTabId)
        const held = this.currentHeldAgentViewport(browserTabId)
        if (!held && !paneOverride) {
          return
        }
        if (held?.keepUserAgent) {
          // The device user agent went with the old CDP session; Orca's mobile identity stands in.
          this.records.dropKeptUserAgent(browserTabId, held)
        }
        void this.setViewportOverride(browserTabId, paneOverride, { source: 'load' })
          .then((applied) => {
            const now = this.records.agentViewport(browserTabId)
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
