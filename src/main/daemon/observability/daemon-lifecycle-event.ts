import {
  bucketDaemonLiveSessionCount,
  type DaemonReplaceReason,
  type DaemonRespawnRefusalReason,
  type DaemonRetireReason
} from '#shared/telemetry/daemon-lifecycle-telemetry'
import { track } from '../../telemetry/client'

function trackQuietly(props: Parameters<typeof track<'daemon_lifecycle'>>[1]): void {
  try {
    track('daemon_lifecycle', props)
  } catch {
    // Telemetry failures must not abort daemon launch or respawn.
  }
}

export function trackDaemonReplaced(
  reason: DaemonReplaceReason,
  liveSessionCount: number | null
): void {
  trackQuietly({
    transition: 'replaced',
    reason,
    live_session_count_bucket: bucketDaemonLiveSessionCount(liveSessionCount)
  })
}

// The app cannot observe the retired daemon's live-session count.
export function trackDaemonRetired(reason: DaemonRetireReason): void {
  trackQuietly({
    transition: 'retired',
    reason,
    live_session_count_bucket: bucketDaemonLiveSessionCount(null)
  })
}

// The wedge this counts emits no `retired` event, so without it a blocked host is invisible.
export function trackDaemonRespawnRefused(reason: DaemonRespawnRefusalReason): void {
  trackQuietly({ transition: 'respawn_refused', reason })
}

/** Its terminals still run but Orca can't reach them, which no other event shows. */
export function noteOlderDaemonsKept(kept: readonly { protocol: number }[]): void {
  console.warn(
    `[daemon] Restart left older terminal services running protocols=${kept.map(({ protocol }) => protocol).join(',')}`
  )
  trackQuietly({ transition: 'kept', reason: 'user_restart' })
}
