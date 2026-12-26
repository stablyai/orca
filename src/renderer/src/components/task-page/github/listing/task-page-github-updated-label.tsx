import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { formatRelativeTime } from '../../task-page-source-context'

export function TaskPageGitHubUpdatedLabel({
  updatedAt
}: {
  updatedAt: string
}): React.JSX.Element {
  // The shared clock can trail a just-fetched item, so read the real time on each tick.
  const label = useNowSnapshot(60_000, () => formatRelativeTime(updatedAt))
  return <>{label}</>
}
