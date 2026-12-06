import type { LucideIcon } from 'lucide-react-native'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { cn, Pressable, View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'

// (44 - 18) / 2: the link's real touch target reaches 44 pt.
const LINK_HIT_SLOP = { top: 13, bottom: 13, left: 12, right: 12 } as const

/** A Home section's plain-list header (footnote muted, 24 above, 8 below): a count after the title, and a muted note or a link at its end. */
export function MobileHomeSectionHeading(props: {
  title: string
  first: boolean
  count?: number
  aside?: string
  asideIcon?: LucideIcon
  /** Turns the aside into a link. */
  onAsidePress?: () => void
}) {
  const colors = useUiColors()
  const isLink = Boolean(props.aside && props.onAsidePress)
  const note = props.aside && !props.onAsidePress ? props.aside : undefined
  return (
    <View className={cn('flex-row items-center gap-3 px-4 pb-2', props.first ? 'pt-4' : 'pt-6')}>
      <View
        accessible
        accessibilityRole="header"
        accessibilityLabel={[props.title, props.count, note]
          .filter((part) => part !== undefined)
          .join(', ')}
        className="min-w-0 flex-1 flex-row items-center gap-1"
      >
        <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink">
          {props.title}
        </Text>
        {props.count !== undefined ? (
          <Text variant="footnote" tone="muted" numberOfLines={1}>
            {props.count}
          </Text>
        ) : null}
      </View>
      {note ? (
        <View className="shrink flex-row items-center gap-1">
          {props.asideIcon ? (
            <Icon icon={props.asideIcon} size={16} color={colors.mutedForeground} />
          ) : null}
          <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink">
            {note}
          </Text>
        </View>
      ) : null}
      {isLink ? (
        <Pressable accessibilityRole="link" hitSlop={LINK_HIT_SLOP} onPress={props.onAsidePress}>
          {({ pressed }) => (
            <Text variant="footnote" tone="brand" className={pressed ? 'opacity-85' : undefined}>
              {props.aside}
            </Text>
          )}
        </Pressable>
      ) : null}
    </View>
  )
}
