// ListRow's measures for the rows ListRow can't draw: a subtitle in a status colour, or a title
// that wraps. Separators come from the enclosing section, as ListRow's do.
import { use, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import { ListRowSeparatorContext, listRowTextInset } from '../ui/components/ListRow'
import { Text } from '../ui/components/Text'
import { ChevronRightGlyph } from '../ui/glyphs'
import { Icon, type UiIcon } from '../ui/icon'
import { MotionSurface, Pressable, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'

type AutomationRowLeading = { kind: 'icon'; icon: UiIcon } | { kind: 'custom'; node: ReactNode }

export function AutomationRow(props: {
  title: string
  /** The title is a sentence and wraps whole rather than cutting off. */
  wrapTitle?: boolean
  tone?: 'default' | 'action'
  subtitle?: string
  subtitleTone?: 'muted' | 'danger'
  subtitleLines?: number
  leading?: AutomationRowLeading
  trailing?: ReactNode
  navigates?: boolean
  onPress?: () => void
  disabled?: boolean
  accessibilityLabel?: string
}) {
  const colors = useUiColors()
  const separator = use(ListRowSeparatorContext)
  const disabled = props.disabled === true
  const twoLine = props.subtitle !== undefined
  const leading =
    props.leading?.kind === 'icon'
      ? ({ kind: 'icon', icon: props.leading.icon } as const)
      : props.leading
        ? ({ kind: 'custom', node: null, width: 40 } as const)
        : undefined
  const interactive = props.onPress !== undefined && !disabled
  const content = (pressed: boolean) => (
    <MotionSurface
      className="min-h-11 flex-row items-center gap-3 px-4 py-3"
      style={pressFillStyle(pressed && interactive, colors.fillPressed)}
    >
      {props.leading?.kind === 'icon' ? (
        <Icon
          icon={props.leading.icon}
          size={20}
          color={disabled ? colors.faintForeground : colors.mutedForeground}
        />
      ) : (
        props.leading?.node
      )}
      <View className="min-w-0 flex-1">
        <Text
          variant={twoLine ? 'headline' : 'body'}
          tone={disabled ? 'faint' : props.tone === 'action' ? 'brand' : 'foreground'}
          numberOfLines={props.wrapTitle ? undefined : 1}
        >
          {props.title}
        </Text>
        {twoLine ? (
          <Text
            variant="subhead"
            tone={props.subtitleTone === 'danger' ? 'danger' : disabled ? 'faint' : 'muted'}
            numberOfLines={props.subtitleLines ?? 1}
          >
            {props.subtitle}
          </Text>
        ) : null}
      </View>
      {props.trailing}
      {props.navigates ? (
        <Icon icon={ChevronRightGlyph} size={20} color={colors.faintForeground} />
      ) : null}
      {separator ? (
        <View
          pointerEvents="none"
          className="absolute right-0 bottom-0 bg-separator"
          style={{ left: listRowTextInset(leading), height: StyleSheet.hairlineWidth }}
        />
      ) : null}
    </MotionSurface>
  )
  if (props.onPress === undefined) {
    return (
      <View
        accessible={props.accessibilityLabel !== undefined}
        accessibilityLabel={props.accessibilityLabel}
        accessibilityState={{ disabled }}
      >
        {content(false)}
      </View>
    )
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.title}
      accessibilityState={{ disabled }}
      onPress={props.onPress}
      disabled={disabled}
    >
      {({ pressed }) => content(pressed)}
    </Pressable>
  )
}
