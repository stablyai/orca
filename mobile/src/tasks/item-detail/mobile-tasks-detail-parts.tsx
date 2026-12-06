import type { ReactNode } from 'react'
import { Check } from 'lucide-react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { Icon } from '../../ui/icon'
import { pressFillStyle, pressScaleStyle } from '../../ui/press'
import { ChevronDownGlyph, ChevronRightGlyph } from '../../ui/glyphs'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { Text } from '../../ui/components/Text'
import { Spinner } from '../../ui/components/Progress'
import { StatusBadge } from '../../ui/components/Badge'
import { COMMENT_REACTION_EMOJI } from '../task-list/mobile-tasks-options'
import type { DetailComment } from '../mobile-tasks-provider-detail-types'

// The detail pages' shared pieces, in Paper tokens: a section's body, its quiet lines and toggle chips.

/** Text under a section header: 16 in from the edges, 8 between its parts. */
export function DetailSectionBody({
  children,
  className
}: {
  children: ReactNode
  className?: string
}) {
  return <View className={cn('gap-2 px-4', className)}>{children}</View>
}

export function DetailMutedText({ children }: { children: ReactNode }) {
  return (
    <Text variant="subhead" tone="muted">
      {children}
    </Text>
  )
}

export function DetailErrorText({ children }: { children: ReactNode }) {
  return (
    <Text variant="footnote" tone="danger">
      {children}
    </Text>
  )
}

/** A section still reading: Paper's spinner naming what loads, at the section's leading edge. */
export function DetailLoading({ label }: { label: string }) {
  return (
    <View className="flex-row">
      <Spinner label={label} />
    </View>
  )
}

export function DetailChipRow({ children }: { children: ReactNode }) {
  return <View className="flex-row flex-wrap gap-2">{children}</View>
}

// Not in Paper: a toggle chip is a small capsule; on, it takes IconButton's selected look.
export function DetailToggleChip({
  label,
  selected,
  disabled,
  dotColor,
  onPress
}: {
  label: string
  selected: boolean
  disabled?: boolean
  // A domain colour (an issue type's own colour) shown as a dot before the label.
  dotColor?: string
  onPress: () => void
}) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
    >
      {({ pressed }) => (
        <MotionSurface
          className={cn(
            'h-8 flex-row items-center gap-1 rounded-full px-3',
            selected ? 'bg-brand-subtle' : 'bg-fill'
          )}
          style={pressScaleStyle(pressed, reduceMotion)}
        >
          {selected ? <Icon icon={Check} size={16} color={colors.brandText} /> : null}
          {dotColor ? (
            <View className="size-2 rounded-full" style={{ backgroundColor: dotColor }} />
          ) : null}
          <Text
            variant="subhead"
            tone={disabled ? 'faint' : selected ? 'brand' : 'foreground'}
            numberOfLines={1}
          >
            {label}
          </Text>
        </MotionSurface>
      )}
    </Pressable>
  )
}

// Not in Paper: a drawer's title with a line under it, set like the Detail page's header.
export function SheetTitleBlock({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <View className="gap-0.5 px-4 pt-2 pb-4">
      <Text variant="headline" accessibilityRole="header">
        {title}
      </Text>
      {subtitle ? (
        <Text variant="subhead" tone="muted">
          {subtitle}
        </Text>
      ) : null}
    </View>
  )
}

// Paper's form-sheet select field: a field-sized fill with the value and a 20 chevron-right; it opens a picker.
export function SheetSelectField({
  label,
  value,
  leading,
  disabled,
  onPress
}: {
  label: string
  value: string
  leading?: ReactNode
  disabled?: boolean
  onPress: () => void
}) {
  const colors = useUiColors()
  return (
    <View className="gap-2">
      <Text variant="footnote" tone={disabled ? 'faint' : 'muted'}>
        {label}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${value}`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
      >
        {({ pressed }) => (
          <MotionSurface
            className="h-11 flex-row items-center gap-3 rounded-md px-3"
            style={pressFillStyle(pressed, colors.fillPressed, colors.fill)}
          >
            {leading}
            <Text tone={disabled ? 'faint' : 'foreground'} numberOfLines={1} className="flex-1">
              {value}
            </Text>
            <Icon icon={ChevronRightGlyph} size={20} color={colors.faintForeground} />
          </MotionSurface>
        )}
      </Pressable>
    </View>
  )
}

// Not in Paper: a footnote section label that shows or hides what follows, with a 16 chevron.
export function DisclosureHeader({
  title,
  expanded,
  onToggle
}: {
  title: string
  expanded: boolean
  onToggle: () => void
}) {
  const colors = useUiColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ expanded }}
      onPress={onToggle}
      className="h-11 flex-row items-center gap-1 self-start"
    >
      <Text variant="footnote" tone="muted">
        {title}
      </Text>
      <View style={expanded ? undefined : { transform: [{ rotate: '-90deg' }] }}>
        <Icon icon={ChevronDownGlyph} size={16} color={colors.mutedForeground} />
      </View>
    </Pressable>
  )
}

// A comment's reactions as soft neutral badges: emoji and count.
export function renderCommentReactions(comment: DetailComment): ReactNode {
  const reactions = (comment.reactions ?? []).filter((reaction) => reaction.count > 0)
  if (reactions.length === 0) {
    return null
  }
  return (
    <View className="mt-1 flex-row flex-wrap gap-1">
      {reactions.map((reaction) => (
        <StatusBadge
          key={reaction.content}
          label={`${COMMENT_REACTION_EMOJI[reaction.content ?? ''] ?? ''} ${reaction.count}`}
        />
      ))}
    </View>
  )
}
