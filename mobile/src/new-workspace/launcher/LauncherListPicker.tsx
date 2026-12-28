import type { ReactNode } from 'react'
import { View } from 'react-native'
import { Plus } from 'lucide-react-native'
import { filterPickerOptions } from '../../components/sheets/picker-option-search'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { LauncherSearchSheet, type LauncherSheetItem } from './LauncherSearchSheet'

export type LauncherListItem = { id: string; label: string; detail?: string }

/** Every project, or every workspace of one: the whole list behind a short menu's last row. */
export function LauncherListPicker<Item extends LauncherListItem>(props: {
  visible: boolean
  placeholder: string
  items: readonly Item[]
  renderIcon: (item: Item) => ReactNode
  selectedId: string | null
  onPick: (item: Item) => void
  action?: { label: string; onPress: () => void }
  onClose: () => void
}) {
  const colors = useMobileColors()
  const { action, items, onClose, onPick, renderIcon, selectedId } = props
  return (
    <LauncherSearchSheet visible={props.visible} placeholder={props.placeholder} onClose={onClose}>
      {(query) => {
        const shown = filterPickerOptions(
          items.map((item) => ({ label: item.label, subtitle: item.detail, item })),
          query
        ).map(({ item }) => item)
        const rows: LauncherSheetItem[] = shown.map((item) => ({
          kind: 'row',
          key: item.id,
          title: item.label,
          subtitle: item.detail,
          icon: renderIcon(item),
          selected: item.id === selectedId,
          onPress: () => {
            onClose()
            onPick(item)
          }
        }))
        return action && !query
          ? [
              ...rows,
              { kind: 'node', key: 'gap', node: <View style={{ height: spacing.md }} /> },
              {
                kind: 'row',
                key: 'action',
                title: action.label,
                accent: true,
                icon: <Plus size={18} color={colors.accentBlue} strokeWidth={2.2} />,
                onPress: action.onPress
              }
            ]
          : rows
      }}
    </LauncherSearchSheet>
  )
}
