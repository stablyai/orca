import { useAppStore } from '@/store/index'
import {
  withPerfNoticeOff,
  type PerfNoticeId
} from '../../../../shared/perf-notices/perf-notice-settings'

/** Choices whose write is still in flight; the store only learns a write once main confirms it. */
const pending = new Map<PerfNoticeId, boolean>()

/** Each write carries every unconfirmed choice, so two quick toggles both stick and none waits on another. */
export function setPerfNoticeOff(id: PerfNoticeId, off: boolean): Promise<void> {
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
