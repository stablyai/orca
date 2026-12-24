import { Archive } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'

export function WorktreeCardArchivedBadge(): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.sidebar.WorktreeCard.archivedInSidebar', 'Archived in sidebar')
  return (
    <span role="img" aria-label={label} title={label} className="inline-flex shrink-0">
      <Archive className="size-3.5" aria-hidden="true" />
    </span>
  )
}
