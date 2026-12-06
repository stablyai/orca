import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Fragment, useState, type ReactNode } from 'react'
import { cn, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import { MobileSearchField } from '../controls/MobileSearchField'
import { SheetHeader } from '../nav-bar/SheetHeader'
import { SheetOptionRow, SheetRowSeparator, SheetRows } from './sheet-rows'

export type PickerOption<T extends string = string> = {
  value: T
  label: string
  subtitle?: string
  disabled?: boolean
  renderIcon?: (selected: boolean) => ReactNode
  /** Options sharing a section are grouped under its header, in the order they appear. */
  section?: string
}

type Props<T extends string = string> = {
  visible: boolean
  title: string
  subtitle?: string
  options: PickerOption<T>[]
  selected: T
  onSelect: (value: T) => void
  onLongSelect?: (value: T) => void
  onClose: () => void
  onAfterClose?: () => void
  zIndex?: number
  searchable?: boolean
}

type PickerModalContentProps<T extends string = string> = Pick<
  Props<T>,
  'options' | 'selected' | 'onSelect' | 'onLongSelect' | 'onClose' | 'searchable'
>

export function PickerModal<T extends string = string>({
  visible,
  title,
  subtitle,
  options,
  selected,
  onSelect,
  onLongSelect,
  onClose,
  onAfterClose,
  zIndex,
  searchable
}: Props<T>) {
  return (
    <BottomDrawer visible={visible} onClose={onClose} onAfterClose={onAfterClose} zIndex={zIndex}>
      {/* Paper's picker sheet: ✕ leading, closes on pick (no Done for single choice). */}
      <SheetHeader title={title} subtitle={subtitle || undefined} onClose={onClose} />

      <PickerModalContent
        options={options}
        selected={selected}
        onSelect={onSelect}
        onLongSelect={onLongSelect}
        onClose={onClose}
        searchable={searchable}
      />
    </BottomDrawer>
  )
}

function PickerModalContent<T extends string = string>({
  options,
  selected,
  onSelect,
  onLongSelect,
  onClose,
  searchable
}: PickerModalContentProps<T>) {
  const t = useMobileTranslation()
  const [query, setQuery] = useState('')
  const visibleOptions = searchable
    ? options.filter((option) =>
        `${option.label} ${option.subtitle ?? ''}`
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase())
      )
    : options
  // Put option rows in shown child; closed BottomDrawer returns null, avoiding hidden-content rebuilds on parent renders.
  const hasIcons = visibleOptions.some((opt) => opt.renderIcon !== undefined)
  const sections: { title: string | undefined; options: PickerOption<T>[] }[] = []
  for (const opt of visibleOptions) {
    const last = sections.at(-1)
    if (last && last.title === opt.section) {
      last.options.push(opt)
    } else {
      sections.push({ title: opt.section, options: [opt] })
    }
  }
  return (
    <View className="gap-2">
      {searchable ? (
        <MobileSearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('automations.mobile.searchOptions', 'Search options')}
        />
      ) : null}
      <SheetRows className="pt-2">
        {sections.map((section, index) => (
          <View key={section.options[0]?.value}>
            {section.title !== undefined ? (
              <View className={cn('px-4 pb-2', index === 0 ? 'pt-2' : 'pt-6')}>
                <Text variant="footnote" tone="muted" accessibilityRole="header" numberOfLines={1}>
                  {section.title}
                </Text>
              </View>
            ) : null}
            {section.options.map((opt, row) => {
              const isSelected = opt.value === selected
              return (
                <Fragment key={opt.value}>
                  {row > 0 ? <SheetRowSeparator leadingIcon={hasIcons} /> : null}
                  <SheetOptionRow
                    label={opt.label}
                    subtitle={opt.subtitle}
                    leading={opt.renderIcon?.(isSelected)}
                    selected={isSelected}
                    disabled={opt.disabled}
                    accessibilityRole="button"
                    onPress={() => {
                      onSelect(opt.value)
                      onClose()
                    }}
                    onLongPress={
                      onLongSelect
                        ? () => {
                            onLongSelect(opt.value)
                            onClose()
                          }
                        : undefined
                    }
                  />
                </Fragment>
              )
            })}
          </View>
        ))}
      </SheetRows>
    </View>
  )
}
