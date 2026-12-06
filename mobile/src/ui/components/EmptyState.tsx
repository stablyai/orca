import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Icon, type UiIcon } from '../icon'
import { cn, MotionSurface, Pressable, View } from '../primitives'
import { pressScaleStyle } from '../press'
import { useUiColors } from '../theme/use-ui-colors'
import { Button } from './Button'
import { Text } from './Text'

// Paper Components › EmptyState (SwiftUI ContentUnavailableView, Primer Blankslate). Centred in the
// content area: a 32 icon, title, body, at most one primary button and one text link under it.
// Copy says what to do and offers the button ("No agents yet" + "New agent"). A search with no
// results repeats the query and has no primary button. Offline only when nothing is cached.

export type EmptyStateAction = { label: string; onPress: () => void; testID?: string }

export type EmptyStateProps = {
  icon: UiIcon
  title: string
  body?: string
  action?: EmptyStateAction
  link?: EmptyStateAction
  className?: string
}

// The 20 line of a link grows to a 44 touch box.
const LINK_HIT_SLOP = 12

export function EmptyState({ icon, title, body, action, link, className }: EmptyStateProps) {
  const colors = useUiColors()
  return (
    <View className={cn('flex-1 items-center justify-center px-8', className)}>
      <Icon icon={icon} size={32} color={colors.mutedForeground} />
      <View className="items-center gap-1 pt-3">
        <Text variant="title" accessibilityRole="header" className="text-center">
          {title}
        </Text>
        {body !== undefined ? (
          <Text variant="subhead" tone="muted" className="text-center">
            {body}
          </Text>
        ) : null}
      </View>
      {action || link ? (
        <View className="items-center gap-3 pt-6">
          {action ? (
            <Button label={action.label} onPress={action.onPress} testID={action.testID} />
          ) : null}
          {link ? <EmptyStateLink {...link} /> : null}
        </View>
      ) : null}
    </View>
  )
}

function EmptyStateLink({ label, onPress, testID }: EmptyStateAction) {
  const reduceMotion = useReduceMotion()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={LINK_HIT_SLOP}
      testID={testID}
    >
      {({ pressed }) => (
        <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
          <Text variant="subhead" tone="brand" className="text-center">
            {label}
          </Text>
        </MotionSurface>
      )}
    </Pressable>
  )
}
