import { GitBranch } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Text } from '../../ui/components/Text'
import { ChevronDownGlyph, ChevronRightGlyph } from '../../ui/glyphs'
import { Icon } from '../../ui/icon'
import { Pressable } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'

// Grows the 32 pt pill to a 44 pt target without pushing the row apart.
const HIT_SLOP = { top: 6, bottom: 6, left: 0, right: 0 } as const

/** A workspace row's "N children" pill, folding its child workspaces. */
export function WorktreeLineageToggle(props: {
  count: number
  collapsed: boolean
  onPress: () => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { count } = props
  return (
    <Pressable
      className="mt-1 h-8 flex-row items-center gap-1 self-start rounded-md bg-fill px-3"
      hitSlop={HIT_SLOP}
      onPress={(event) => {
        event.stopPropagation()
        props.onPress()
      }}
    >
      <Icon icon={GitBranch} size={16} color={colors.mutedForeground} />
      <Text variant="footnote" weight="semibold" tone="muted">
        {count === 1
          ? t('components.worktreeListRow.children_one', '{{count}} child', { count })
          : t('components.worktreeListRow.children_other', '{{count}} children', { count })}
      </Text>
      <Icon
        icon={props.collapsed ? ChevronRightGlyph : ChevronDownGlyph}
        size={16}
        color={colors.mutedForeground}
      />
    </Pressable>
  )
}
