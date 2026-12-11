import { track } from '@/diagnostics/telemetry/telemetry'
import type { EventProps } from '../../../../shared/telemetry/telemetry-event-classification'
import type { APP_RAIL_WIDTH_BUCKETS } from '../../../../shared/telemetry/schemas/telemetry-app-rail-event-schemas'

type AppRailWidthBucket = (typeof APP_RAIL_WIDTH_BUCKETS)[number]
export type AppRailAutoHideSource = EventProps<'app_rail_auto_hide_toggled'>['source']

const SAMPLE_RATE = 0.2
// Decided once per launch rather than per click, so a session's hide and later unhide land together (or not at all)
// and the 80% sampled out never pay for the IPC hop or main-side validation.
let sampledIn: boolean | undefined

export function appRailWidthBucket(width: number): AppRailWidthBucket {
  if (width < 1280) {
    return 'lt_1280'
  }
  if (width < 1440) {
    return '1280_1439'
  }
  if (width < 1680) {
    return '1440_1679'
  }
  if (width < 1920) {
    return '1680_1919'
  }
  return width < 2560 ? '1920_2559' : 'gte_2560'
}

export function trackAppRailAutoHideToggled(
  autoHide: boolean,
  source: AppRailAutoHideSource
): void {
  sampledIn ??= Math.random() < SAMPLE_RATE
  if (!sampledIn) {
    return
  }
  track('app_rail_auto_hide_toggled', {
    auto_hide: autoHide,
    source,
    window_width_bucket: appRailWidthBucket(window.innerWidth),
    screen_width_bucket: appRailWidthBucket(window.screen.width),
    sample_rate: SAMPLE_RATE
  })
}
