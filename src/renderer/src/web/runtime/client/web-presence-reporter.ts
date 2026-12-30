import { subscribeAutoAckPresenceSignals } from '@/attention/agent-auto-ack-presence'
import { DESKTOP_AWAY_SECONDS } from '../../../../../shared/app-lifecycle/presence/desktop-away-threshold'
import {
  DESKTOP_PRESENCE_REPORT_INTERVAL_MS,
  NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY
} from '../../../../../shared/app-lifecycle/presence/desktop-client-presence'
import type { WebRuntimeClient } from './web-runtime-client'
import { subscribeWebRuntimeStatus, webRuntimeState } from './web-runtime-session'

const AWAY_MS = DESKTOP_AWAY_SECONDS * 1000
const REPORT_TIMEOUT_MS = 10_000

type Sent = { client: WebRuntimeClient; epoch: number; away: boolean; at: number }

/** False once the clock steps back past `at`, so a correction cannot stretch presence. */
function isWithin(at: number, ms: number): boolean {
  const elapsed = Date.now() - at
  return elapsed >= 0 && elapsed < ms
}

/** Report use of this browser tab so the host honors phones' away-only policy, as paired desktops do. */
export function startWebPresenceReporter(): () => void {
  let lastInputAt = Number.NEGATIVE_INFINITY
  let sent: Sent | null = null
  let timer: number | undefined

  const isAway = (): boolean =>
    !isWithin(lastInputAt, AWAY_MS) ||
    // Phones freeze hidden pages, so a later idle report might never leave.
    (document.visibilityState === 'hidden' && window.matchMedia('(pointer: coarse)').matches)

  const update = (): void => {
    window.clearTimeout(timer)
    const client = webRuntimeState.activeClient
    const host = client?.statusOwner?.read()
    // Connecting and learning capabilities both publish a status, which runs this again.
    if (
      !client ||
      host?.transport !== 'ready' ||
      !host.status?.capabilities?.includes(NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY)
    ) {
      return
    }
    const away = isAway()
    const epoch = client.connectionEpoch
    const last = sent?.client === client && sent.epoch === epoch ? sent : null
    // The host reads silence as away, so only a "present" report needs renewing or retracting.
    const due = away
      ? last?.away === false
      : !last || last.away || !isWithin(last.at, DESKTOP_PRESENCE_REPORT_INTERVAL_MS)
    if (due) {
      sent = { client, epoch, away, at: Date.now() }
      // A lost report is renewed while in use, and otherwise expires on the host.
      void client
        .call(
          'notifications.reportDesktopPresence',
          { away },
          { timeoutMs: REPORT_TIMEOUT_MS, expectedConnectionEpoch: epoch }
        )
        .catch(() => {})
    }
    if (!away) {
      timer = window.setTimeout(
        update,
        Math.min(DESKTOP_PRESENCE_REPORT_INTERVAL_MS, lastInputAt + AWAY_MS - Date.now())
      )
    }
  }

  const unsubscribeStatus = subscribeWebRuntimeStatus(update)
  const unsubscribeSignals = subscribeAutoAckPresenceSignals(update, () => {
    const returned = !isWithin(lastInputAt, AWAY_MS)
    lastInputAt = Date.now()
    if (returned) {
      update()
    }
  })
  return () => {
    window.clearTimeout(timer)
    unsubscribeStatus()
    unsubscribeSignals()
  }
}
