import { webContents } from 'electron'
import {
  assertRemoteCliBrowserAccess,
  runOutsideRemoteCliBrowserScope
} from '../../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import * as cdp from '../../../cdp/debugger/guest-cdp-metrics'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'
import type { BrowserViewportEmulation } from './browser-viewport-emulation'
import { settingRollbacks } from './browser-viewport-recovery'
import type { ApplyViewportOptions, BrowserViewportRecords } from './browser-viewport-records'

/** Queues one size change; when it fails or loses its right to the page, puts the settings it touched back. */
export class BrowserRevertibleViewportOps {
  constructor(
    private readonly guests: Pick<BrowserGuestLookup, 'guestIdByPageId'>,
    private readonly records: Pick<
      BrowserViewportRecords,
      'preset' | 'agentViewport' | 'paneViewport' | 'hasTransient'
    >,
    private readonly emulation: Pick<BrowserViewportEmulation, 'enqueue' | 'apply'>
  ) {}

  enqueue(
    browserTabId: string,
    guestId: number | undefined,
    apply: (attempt: cdp.ViewportAttempt) => Promise<boolean>,
    kind: 'held' | 'transient' = 'held'
  ): Promise<boolean> {
    return this.emulation.enqueue(browserTabId, async () => {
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
        const currentGuest = this.guests.guestIdByPageId.get(browserTabId)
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
              const current = this.records.preset(browserTabId)
              const prior = current?.guestWebContentsId === guestId ? current : null
              const held = this.records.agentViewport(browserTabId)
              const transient = this.records.hasTransient(browserTabId)
              const requested = prior?.requested ?? null
              const identityPreset = transient
                ? (held?.override ?? this.records.paneViewport(browserTabId))
                : requested
              const stale = prior?.stale
              const finishLegacy = Boolean(
                attempt.device || !!identityPreset?.mobile !== !!prior?.applied?.mobile
              )
              const finishPreset = metrics === 'only' && (finishLegacy || Boolean(stale))
              const device = attempt.device ?? (stale?.device ? 'deferred' : undefined)
              return this.emulation.apply(browserTabId, requested, guestId, {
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
              const all =
                kind === 'transient' && (attempt.touch !== undefined || attempt.mouse !== undefined)
              const reapply = async (): Promise<boolean> =>
                ownsMetrics() && restore(all ? undefined : 'only')
              void this.emulation.enqueue(browserTabId, reapply).catch(() => {})
            }
            // A live device is already active even if the duplicate hold fails.
            if (revoked || attempt.device !== 'live') {
              late = () => runOutsideRemoteCliBrowserScope(retry)
              const mutated =
                attempt.touch !== undefined ||
                attempt.mouse !== undefined ||
                attempt.identity !== undefined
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
}
