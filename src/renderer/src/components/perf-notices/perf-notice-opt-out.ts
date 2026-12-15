import type { PerfNoticeId } from '../../../../shared/perf-notices/perf-notice-settings'

export function setPerfNoticeOff(id: PerfNoticeId, off: boolean): void {
  void window.api.settings.setPerfNoticeOff({ id, off }).catch((error) => {
    console.error('Failed to update performance notice preference:', error)
  })
}
