import type { ComponentProps } from 'react'
import { Archive, ArchiveRestore } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { RowEndButton } from './RowEndButton'

/** Archive for a compact agent row; it takes the time's place while the row is hovered. */
export function RowArchiveButton({
  onArchive,
  archived = false,
  ...end
}: {
  onArchive: () => void
  archived?: boolean
} & Pick<ComponentProps<typeof RowEndButton>, 'time' | 'besideTime'>): React.JSX.Element {
  const t = useTranslate()
  return (
    <RowEndButton
      label={archived ? t('threads.unarchive', 'Unarchive') : t('threads.archive', 'Archive')}
      icon={archived ? ArchiveRestore : Archive}
      onPress={onArchive}
      {...end}
    />
  )
}
