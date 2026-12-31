import type { TelemetrySettings } from '#shared/telemetry/telemetry-settings-types'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { utcDayIndex } from '#shared/telemetry/telemetry-day'

type Summary = EventProps<'agy_account_result'>
type Result = keyof Summary['counts']
let observe: ((result?: Result) => void) | undefined

export function recordAgyAccountResult(result: Result) {
  observe?.(result)
}

export function bindAgyAccountResults(
  store: {
    getSettings(): { telemetry?: TelemetrySettings }
    updateSettings(patch: { telemetry: TelemetrySettings }): unknown
  },
  enabled: () => boolean,
  emit: (summary: Summary) => void
) {
  observe = (result) => {
    try {
      if (!enabled()) {
        return
      }
      const telemetry = store.getSettings().telemetry
      if (!telemetry) {
        return
      }
      const day = utcDayIndex()
      const saved = telemetry.agyAccounts
      if (saved && saved.day > day) {
        return
      }
      const counts = { ...(saved?.day === day ? saved.counts : {}) }
      if (result) {
        counts[result] = Math.min(1000000, (counts[result] ?? 0) + 1)
      } else if (!saved || saved.day === day) {
        return
      }
      store.updateSettings({ telemetry: { ...telemetry, agyAccounts: { day, counts } } })
      if (saved && saved.day < day && Object.keys(saved.counts).length) {
        const usage_day = new Date(saved.day * 86400000).toISOString().slice(0, 10)
        emit({ usage_day, counts: saved.counts })
      }
    } catch {
      // Measurement must never interrupt an account operation.
    }
  }
}

export const flushAgyAccountResults = () => observe?.()

type LoginWay = EventProps<'agy_login_way'>
let reportWay: ((props: LoginWay) => void) | undefined

export function bindAgyLoginWay(report: (props: LoginWay) => void) {
  reportWay = report
}

/** Once per run: which way this computer keeps saved accounts, and the agy it was first seen with. */
export function recordAgyLoginWay(way: LoginWay['way'], version: string) {
  const agy_version = /^\d{1,4}\.\d{1,4}\.\d{1,6}/.exec(version)?.[0]
  if (agy_version) {
    reportWay?.({ way, agy_version })
    reportWay = undefined
  }
}
