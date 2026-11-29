import { useAppStore } from '@/store/index'
import {
  withPerfNoticeOff,
  type PerfNoticeId
} from '../../../../shared/perf-notices/perf-notice-settings'

/** Choices whose write is still in flight; the store only learns a write once main confirms it. */
const pending = new Map<PerfNoticeId, boolean>()
let unsubscribeBroadcasts: (() => void) | null = null

/** Each write carries every unconfirmed choice, so two quick toggles both stick and none waits on another. */
export function setPerfNoticeOff(id: PerfNoticeId, off: boolean): Promise<void> {
  // Why: main skips the sender when it broadcasts, so a change arriving here came from elsewhere
  // and already holds what main applied; replaying older choices over it would undo it.
  unsubscribeBroadcasts ??= window.api.settings.onChanged((updates) => {
    if ('perfNoticesOff' in updates) {
      pending.clear()
    }
  })
  pending.set(id, off)
  const { settings, updateSettings } = useAppStore.getState()
  let perfNoticesOff = settings?.perfNoticesOff
  for (const [pendingId, pendingOff] of pending) {
    perfNoticesOff = withPerfNoticeOff({ perfNoticesOff }, pendingId, pendingOff)
  }
  return Promise.resolve(updateSettings({ perfNoticesOff })).finally(() => {
    if (pending.get(id) === off) {
      pending.delete(id)
    }
  })
}
