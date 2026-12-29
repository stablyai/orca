import { useContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { ThreadRowsVisible } from '../unified/unified-threads-store'
import { snoozeWakeLabel } from './snooze-presets'

/** When a snoozed thread comes back; it stands out like a status, not like an age. */
export function SnoozeWakeTime({ until }: { until: number }): React.JSX.Element {
  const t = useTranslate()
  const label = useNowSnapshot(
    30_000,
    (now) => snoozeWakeLabel(until, now, t),
    useContext(ThreadRowsVisible)
  )
  return (
    <span className="text-xs leading-none font-medium tabular-nums text-foreground">{label}</span>
  )
}
