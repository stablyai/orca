import { Check, CircleAlert } from 'lucide-react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import {
  TRAY_AGENT_PANEL_LANES,
  type TrayAgentPanelCounts,
  type TrayAgentPanelLane
} from '../../../../shared/tray-agent-panel/tray-agent-panel-snapshot'

const LANE_CLASS: Record<TrayAgentPanelLane, string> = {
  attention: 'text-destructive',
  working: 'text-foreground',
  done: 'text-status-success'
}

function LaneIcon({ lane }: { lane: TrayAgentPanelLane }): React.JSX.Element {
  if (lane === 'working') {
    return <LoadingSpinner className="size-3" />
  }
  const Icon = lane === 'done' ? Check : CircleAlert
  return <Icon aria-hidden="true" className="size-3" />
}

/** Nonzero lanes only, most urgent first; the same glyphs as the notch so the surfaces agree. */
export function TrayAgentPanelLaneCounts({
  counts
}: {
  counts: TrayAgentPanelCounts
}): React.JSX.Element {
  const t = useTranslate()
  const labels: Record<TrayAgentPanelLane, string> = {
    attention: t('trayPanel.count.attention', '{{count}} need input', { count: counts.attention }),
    working: t('trayPanel.count.working', '{{count}} working', { count: counts.working }),
    done: t('trayPanel.count.done', '{{count}} finished', { count: counts.done })
  }
  return (
    <span className="ml-auto flex shrink-0 items-center gap-2.5">
      {TRAY_AGENT_PANEL_LANES.filter((lane) => counts[lane] > 0).map((lane) => (
        <span
          key={lane}
          role="status"
          aria-label={labels[lane]}
          className={`flex items-center gap-1 text-2xs font-medium tabular-nums ${LANE_CLASS[lane]}`}
        >
          <LaneIcon lane={lane} />
          <span aria-hidden="true">{counts[lane] > 99 ? '99+' : counts[lane]}</span>
        </span>
      ))}
    </span>
  )
}
