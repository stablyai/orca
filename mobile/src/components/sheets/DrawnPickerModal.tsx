import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useState } from 'react'
import { View } from 'react-native'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import {
  LIST_LEADING_INSET,
  LIST_ROW_PADDING,
  ListGroup,
  ListRow,
  SectionHeader
} from '../list/ListGroup'
import { MobileSearchField } from '../controls/MobileSearchField'
import { SheetHeader } from '../nav-bar/SheetHeader'
import { filterPickerOptions, groupPickerSections, type PickerOption } from './picker-options'

export type { PickerOption }

export type PickerModalProps<T extends string = string> = {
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
  PickerModalProps<T>,
  'options' | 'selected' | 'onSelect' | 'onLongSelect' | 'onClose' | 'searchable'
>

export function DrawnPickerModal<T extends string = string>({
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
}: PickerModalProps<T>) {
  return (
    <BottomDrawer visible={visible} onClose={onClose} onAfterClose={onAfterClose} zIndex={zIndex}>
      <SheetHeader title={title} subtitle={subtitle || undefined} />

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
  const styles = useThemedStyles(stylesSheet)
  const [query, setQuery] = useState('')
  const visibleOptions = searchable ? filterPickerOptions(options, query) : options
  // Put option rows in shown child; closed BottomDrawer returns null, avoiding hidden-content rebuilds on parent renders.
  const hasIcons = visibleOptions.some((opt) => opt.renderIcon !== undefined)
  const sections = groupPickerSections(visibleOptions)
  return (
    <View style={styles.content}>
      {searchable ? (
        <MobileSearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('automations.mobile.searchOptions', 'Search options')}
        />
      ) : null}
      {sections.map((section, index) => (
        <View key={section.options[0]?.value}>
          {section.title !== undefined ? (
            <SectionHeader title={section.title} first={index === 0} />
          ) : null}
          <ListGroup separatorInset={hasIcons ? LIST_LEADING_INSET : LIST_ROW_PADDING}>
            {section.options.map((opt) => {
              const isSelected = opt.value === selected
              return (
                <ListRow
                  key={opt.value}
                  title={opt.label}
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
              )
            })}
          </ListGroup>
        </View>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  content: {
    gap: spacing.sm
  }
}))
