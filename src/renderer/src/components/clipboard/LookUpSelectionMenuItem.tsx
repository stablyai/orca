import { BookOpen } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { canUseMacLookUp } from '@/lib/text-input/macos-look-up-selection'
import { formatLookUpSelectionLabel } from '../../../../shared/text/look-up-selection-label'

type LookUpSelectionMenuItemProps = {
  text: string
  onSelect: () => void
}

export function LookUpSelectionMenuItem({
  text,
  onSelect
}: LookUpSelectionMenuItemProps): React.JSX.Element | null {
  const t = useTranslate()
  if (!canUseMacLookUp) {
    return null
  }
  const labelText = formatLookUpSelectionLabel(text)
  if (!labelText) {
    return null
  }
  return (
    <DropdownMenuItem onSelect={onSelect}>
      <BookOpen />
      <span className="truncate">
        {t('menu.lookUpSelection', 'Look Up “{{text}}”', { text: labelText })}
      </span>
    </DropdownMenuItem>
  )
}
