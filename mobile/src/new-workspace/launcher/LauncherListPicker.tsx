import type { ReactNode } from 'react'
import { View } from 'react-native'
import { Plus } from 'lucide-react-native'
import { filterPickerOptions } from '../../components/sheets/picker-option-search'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { LauncherSearchSheet, type LauncherSheetItem } from './LauncherSearchSheet'

/** Every project, or every workspace of one: the whole list behind a short menu's last row. */
export function LauncherListPicker<Item>(props: {
  visible: boolean
  placeholder: string
  items: readonly Item[]
  describe: (item: Item) => { id: string; label: string; detail?: string }
  renderIcon: (item: Item) => ReactNode
  selectedId: string | null
  /** Replaces the label-and-detail match, e.g. to match a project by the host it runs on. */
  filter?: (items: readonly Item[], query: string) => readonly Item[]
  /** Replaces id equality, for rows whose id narrows a project to one host. */
  isSelected?: (id: string) => boolean
  onPick: (item: Item) => void
  action?: { label: string; onPress: () => void }
  onClose: () => void
}) {
  const colors = useMobileColors()
  const { action, describe, filter, isSelected, items, onClose, onPick, renderIcon, selectedId } =
    props
  return (
    <LauncherSearchSheet visible={props.visible} placeholder={props.placeholder} onClose={onClose}>
      {(query) => {
        const described = (filter ? filter(items, query) : items).map((item) => {
          const { id, label, detail } = describe(item)
          return { id, label, subtitle: detail, item }
        })
        const shown = filter ? described : filterPickerOptions(described, query)
        const rows: LauncherSheetItem[] = shown.map(({ id, label, subtitle, item }) => ({
          kind: 'row',
          key: id,
          title: label,
          subtitle,
          icon: renderIcon(item),
          selected: isSelected ? isSelected(id) : id === selectedId,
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
