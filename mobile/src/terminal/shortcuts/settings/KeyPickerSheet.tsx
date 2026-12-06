import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { ListRow } from '../../../ui/components/ListRow'
import { ListSection } from '../../../ui/components/ListSection'
import { Sheet } from '../../../ui/components/Sheet'
import { SheetHeader } from '../../../ui/components/sheet-header'

export type KeyPickerOption = { value: string; label: string; subtitle?: string }

/** Paper's picker sheet for adding a key: tap one to add it and close. */
export function KeyPickerSheet({
  visible,
  title,
  options,
  onPick,
  onClose,
  onAfterClose
}: {
  visible: boolean
  title: string
  options: readonly KeyPickerOption[]
  onPick: (value: string) => void
  onClose: () => void
  onAfterClose: () => void
}) {
  const t = useMobileTranslation()
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onAfterClose={onAfterClose}
      header={
        <SheetHeader
          kind="picker"
          title={title}
          onClose={onClose}
          closeLabel={t('common.close', 'Close')}
        />
      }
    >
      <ListSection variant="plain" className="pt-2">
        {options.map((option) => (
          <ListRow
            key={option.value}
            title={option.label}
            subtitle={option.subtitle}
            onPress={() => onPick(option.value)}
          />
        ))}
      </ListSection>
    </Sheet>
  )
}
