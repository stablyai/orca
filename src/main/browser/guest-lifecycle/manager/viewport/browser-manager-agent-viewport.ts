import { webContents } from 'electron'
import type { BrowserViewportOverride } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { onElectronDebuggerLeaseDetached } from '../../../cdp/debugger/electron-debugger-lease'
import {
  remoteCliBrowserScopeWorkspaceId,
  runOutsideRemoteCliBrowserScope,
  assertRemoteCliBrowserAccess
} from '../../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { sendGuestCdpCommand } from '../../../cdp/debugger/guest-cdp-command'
import * as cdp from '../../../cdp/debugger/guest-cdp-metrics'
import { settingRollbacks } from './browser-manager-viewport-recovery'
import { BrowserManagerDevTools } from '../devtools/browser-manager-devtools'
import type {
  HeldAgentViewport,
  ApplyViewportOptions,
  BrowserViewportOverrideOptions,
  BrowserViewportOverrideSource
} from './browser-manager-viewport-scroll-state'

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
    requested: BrowserViewportOverride | null,
    options?: BrowserViewportOverrideOptions
  ): Promise<boolean> {
    const override = this.noteViewportRequest(browserTabId, requested, options?.source ?? 'user')
    const guestId = this.webContentsIdByTabId.get(browserTabId)
    const remote = remoteCliBrowserScopeWorkspaceId() !== undefined
    if (!remote) {
      this.recordViewport(browserTabId, override, remote, guestId)
    }
    return this.enqueueAgentViewport(browserTabId, guestId, (attempt) => {
      if (remote) {
        if (this.webContentsIdByTabId.get(browserTabId) !== guestId) {
          options?.errors?.push('The page was replaced or closed')
          return Promise.resolve(false)
        }
        this.recordViewport(browserTabId, override, remote, guestId)
      }
      return this.runViewportRequest(browserTabId, requested, guestId, options, attempt)
    })
  }

  private enqueueAgentViewport(
    browserTabId: string,
    guestId: number | undefined,
    apply: (attempt: cdp.ViewportAttempt) => Promise<boolean>,
    kind: 'held' | 'transient' = 'held'
  ): Promise<boolean> {
    return this.enqueueViewportOp(browserTabId, async () => {
      assertRemoteCliBrowserAccess(guestId)
      const start = cdp.readSettingsEpoch()
      let committed = false
      let appliedEpoch: number | undefined
      let late: (() => void) | undefined
      const attempt: cdp.ViewportAttempt = {
        onMetricsApplied(epoch) {
          appliedEpoch = epoch
          late?.()
        }
      }
      try {
        committed = await apply(attempt)
        return committed
      } finally {
        const currentGuest = this.webContentsIdByTabId.get(browserTabId)
        if (!committed && guestId !== undefined && currentGuest === guestId) {
          const guest = webContents.fromId(guestId)
          if (guest) {
            let revoked = false
            try {
              assertRemoteCliBrowserAccess(guestId)
            } catch {
              revoked = true
            }
            const restore = (metrics?: ApplyViewportOptions['metrics']): Promise<boolean> => {
              // An older late acknowledgement can arrive after a second command timed out.
              const current = this.viewportPresetByTabId.get(browserTabId)
              const prior = current?.guestWebContentsId === guestId ? current : null
              const held = this.agentViewportByTabId.get(browserTabId)
              const transient = this.transientAgentViewportTabIds.has(browserTabId)
              const requested = prior?.requested ?? null
              const identityPreset = transient
                ? (held?.override ?? this.paneViewportByTabId.get(browserTabId) ?? null)
                : requested
              const stale = prior?.stale
              const finishLegacy = Boolean(
                attempt.device || !!identityPreset?.mobile !== !!prior?.applied?.mobile
              )
              const finishPreset = metrics === 'only' && (finishLegacy || Boolean(stale))
              const device = attempt.device ?? (stale?.device ? 'deferred' : undefined)
              return this.doSetViewportOverrideImpl(browserTabId, requested, guestId, {
                metrics: finishPreset ? undefined : metrics,
                keepUserAgent: !device && held?.keepUserAgent,
                restoreEpoch: appliedEpoch,
                // A late retry can finish a newer desktop preset whose metrics timed out.
                rollback: finishPreset
                  ? finishLegacy
                    ? { ...settingRollbacks(start), ...attempt, ...(device ? { device } : {}) }
                    : { ...attempt, ...settingRollbacks(stale), device }
                  : device
                    ? { ...attempt, device }
                    : attempt,
                identityPreset
              })
            }
            const ownsMetrics = (): boolean =>
              appliedEpoch !== undefined &&
              cdp.canRestoreGuestMetrics(guest, appliedEpoch, () => retry, 'command')
            const retry = (): void => {
              const all = kind === 'transient' && attempt.touch !== undefined
              const reapply = async (): Promise<boolean> =>
                ownsMetrics() && restore(all ? undefined : 'only')
              void this.enqueueViewportOp(browserTabId, reapply).catch(() => {})
            }
            // A live device is already active even if the duplicate hold fails.
            if (revoked || attempt.device !== 'live') {
              late = () => runOutsideRemoteCliBrowserScope(retry)
              const mutated = attempt.touch !== undefined || attempt.identity !== undefined
              if (
                (revoked || attempt.device || mutated) &&
                (kind === 'held' || appliedEpoch !== undefined)
              ) {
                await runOutsideRemoteCliBrowserScope(() =>
                  restore(ownsMetrics() ? undefined : 'preserve')
                )
              } else if (appliedEpoch !== undefined) {
                late()
              }
            }
          }
        }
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
    guestId: number | undefined,
    options: BrowserViewportOverrideOptions = {},
    attempt: cdp.ViewportAttempt
  ): Promise<boolean> {
    const source = options.source ?? 'user'
    const guest = guestId === undefined ? null : webContents.fromId(guestId)
    const previousHeld = this.agentViewportByTabId.get(browserTabId)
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
          (await this.writeCdpUserAgentOverride(guest, { userAgent: '' })) ||
          !this.canOverrideUserAgentOverCdp(guest)
      } else if (source === 'agent' && options.device) {
        attempt.device = options.device.live ? 'live' : 'deferred'
        attempt.identity = options.device.identity
        attempt.touch = options.device.live ? cdp.readSettingsEpoch() : undefined
        this.cdpUserAgentOverrideStateByGuestId.delete(guest.id)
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
    const applied = await this.doSetViewportOverrideImpl(browserTabId, effective, guestId, apply)
    assertRemoteCliBrowserAccess(guestId)
    const currentGuest = this.webContentsIdByTabId.get(browserTabId) === guestId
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
    if (current && current.guestWebContentsId === guestId) {
      const kept = this.agentViewportByTabId.get(browserTabId)?.override ?? null
      const fallback =
        source === 'agent' && this.transientAgentViewportTabIds.has(browserTabId)
          ? current.requested
          : (kept ?? this.paneViewportByTabId.get(browserTabId) ?? null)
      const next = applied ? effective : fallback
      this.clearStaleScrollBounds(browserTabId, current.requested, next)
      this.viewportPresetByTabId.set(browserTabId, { ...current, requested: next })
    }
    // A reloaded renderer's mirror catches up here; an older caller's size ends at this load.
    if (source === 'load' && (this.transientAgentViewportTabIds.delete(browserTabId) || held)) {
      this.sendHeldAgentViewport(browserTabId, held?.override ?? null)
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
    target: { browserPageId: string; webContentsId: number },
    override: BrowserViewportOverride,
    apply: (attempt: cdp.ViewportAttempt) => Promise<void>
  ): Promise<boolean> {
    const { browserPageId: browserTabId, webContentsId: guestWebContentsId } = target
    const run = async (attempt: cdp.ViewportAttempt): Promise<boolean> => {
      const current = (): boolean =>
        this.webContentsIdByTabId.get(browserTabId) === guestWebContentsId
      if (!current()) {
        return false
      }
      await apply(attempt)
      assertRemoteCliBrowserAccess(guestWebContentsId)
      if (!current()) {
        return false
      }
      this.recordTransientViewport(browserTabId, guestWebContentsId, override)
      this.transientAgentViewportTabIds.add(browserTabId)
      this.sendHeldAgentViewport(browserTabId, override)
      return true
    }
    return this.enqueueAgentViewport(browserTabId, guestWebContentsId, run, 'transient')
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
