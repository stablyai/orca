import type { ReactNode } from 'react'
import { View } from 'react-native'
import { Plus } from 'lucide-react-native'
import { filterPickerOptions } from '../../components/sheets/picker-option-search'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { LauncherSearchSheet, type LauncherSheetItem } from './LauncherSearchSheet'

export type LauncherListSection<Item> = {
  id: string
  title: string
  items: readonly Item[]
}

/** Every project, or every workspace of one: the whole list behind a short menu's last row. */
export function LauncherListPicker<Item>(props: {
  visible: boolean
  placeholder: string
  items: readonly Item[]
  /** Items pinned above grouped sections when the search query is empty. */
  leadingItems?: readonly Item[]
  /** Optional grouped sections when the search query is empty; falls back to flat search results while searching. */
  sections?: readonly LauncherListSection<Item>[]
  describe: (item: Item) => { id: string; label: string; detail?: string }
  renderIcon: (item: Item) => ReactNode
  selectedId: string | null
  onPick: (item: Item) => void
  action?: { label: string; onPress: () => void }
  onClose: () => void
}) {
  const colors = useMobileColors()
  const {
    action,
    describe,
    items,
    leadingItems,
    onClose,
    onPick,
    renderIcon,
    sections,
    selectedId
  } = props
  return (
    <LauncherSearchSheet visible={props.visible} placeholder={props.placeholder} onClose={onClose}>
      {(query) => {
        const buildRow = (
          id: string,
          label: string,
          subtitle: string | undefined,
          item: Item
        ): LauncherSheetItem => ({
          kind: 'row',
          key: id,
          title: label,
          subtitle,
          icon: renderIcon(item),
          selected: id === selectedId,
          onPress: () => {
            onClose()
            onPick(item)
          }
        })
        const toRow = (item: Item): LauncherSheetItem => {
          const { id, label, detail } = describe(item)
          return buildRow(id, label, detail, item)
        }
        const nonEmptySections = !query
          ? sections?.filter((section) => section.items.length > 0)
          : undefined
        const rows: LauncherSheetItem[] =
          nonEmptySections && nonEmptySections.length >= 2
            ? [
                ...(leadingItems ?? []).map(toRow),
                ...nonEmptySections.flatMap((section) => [
                  { kind: 'header' as const, key: `header:${section.id}`, title: section.title },
                  ...section.items.map(toRow)
                ])
              ]
            : filterPickerOptions(
                items.map((item) => {
                  const { id, label, detail } = describe(item)
                  return { id, label, subtitle: detail, item }
                }),
                query
              ).map(({ id, label, subtitle, item }) => buildRow(id, label, subtitle, item))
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
