import { useTranslate } from '@/i18n/use-translate'
import {
  SIDEBAR_ACTIVITY_MARK_CLASS,
  sidebarActivityMark,
  type SidebarActivityCounts
} from './sidebar-activity-mark'

export type { SidebarActivityCounts } from './sidebar-activity-mark'

/** "Needs You: 3" / "Working: 2"; null when nothing is waiting or working, so the bell stays plain. */
export function useSidebarActivitySummary(counts: SidebarActivityCounts): string | null {
  const t = useTranslate()
  if (counts.attention > 0) {
    return `${t('dashboardPopout.bucket.attention', 'Needs You')}: ${counts.attention}`
  }
  if (counts.working > 0) {
    return `${t('dashboardPopout.bucket.working', 'Working')}: ${counts.working}`
  }
  return null
}

/** The bell's mark; the count lives in the tooltip and in this screen-reader text. */
export function SidebarActivityBadge({
  summary,
  counts
}: {
  summary: string | null
  counts: SidebarActivityCounts
}): React.JSX.Element | null {
  const mark = sidebarActivityMark(counts)
  if (!summary || !mark) {
    return null
  }
  return (
    <>
      <span className="sr-only">{summary}</span>
      <span
        aria-hidden
        data-activity-mark={mark}
        // Ringed in the header's color so it reads as cut out of the bell.
        className={`pointer-events-none absolute top-1 right-1 size-1.5 rounded-full ring-2 ring-worktree-sidebar ${SIDEBAR_ACTIVITY_MARK_CLASS[mark]}`}
      />
    </>
  )
}
