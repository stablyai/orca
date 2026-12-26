import type { ReactNode } from 'react'
import { Archive, ArchiveRestore } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { RowEndButton } from './RowEndButton'

/** Archive for a compact agent row; it takes the time's place while the row is hovered. */
export function RowArchiveButton({
  onArchive,
  archived = false,
  time
}: {
  onArchive: () => void
  archived?: boolean
  time?: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <RowEndButton
      label={archived ? t('threads.unarchive', 'Unarchive') : t('threads.archive', 'Archive')}
      icon={archived ? ArchiveRestore : Archive}
      onPress={onArchive}
      time={time}
    />
  )
}
