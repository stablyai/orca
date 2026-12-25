import { useIntlLocale } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { SubagentElapsed } from '../../../subagents/NativeChatSubagentRun'
import type { WorkerDockRowView } from './WorkerDockRow'

/** How long running work has run, or how long ago anything else reached its state. */
export function WorkerDockRowTime({
  row,
  visible
}: {
  row: WorkerDockRowView
  visible: boolean
}): React.JSX.Element | null {
  const locale = useIntlLocale()
  const elapsed = row.state === 'running' && row.startedAt !== null
  const at = elapsed ? row.startedAt : row.changedAt
  const ago = useNowSnapshot(
    30_000,
    (now) => (at === null || elapsed ? '' : formatUiRelativeTime(Math.min(0, at - now), locale)),
    visible && at !== null && !elapsed
  )
  return at === null ? null : (
    <span className="tabular-nums" title={new Date(at).toLocaleString(locale)}>
      {elapsed ? <SubagentElapsed startedAt={at} settledAt={null} counting={visible} /> : ago}
    </span>
  )
}
