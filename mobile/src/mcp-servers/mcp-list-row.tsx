// ListRow's measures and look for MCP rows that need what ListRow can't take: a status dot on the
// subtitle, a danger subtitle, a brand value, a radio or checkbox role, and a busy state.
import { use, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import { StatusBadge, type StatusTone } from '../ui/components/Badge'
import {
  ListRowSeparatorContext,
  listRowTextInset,
  type ListRowLeading
} from '../ui/components/ListRow'
import { Switch, type SwitchProps } from '../ui/components/Switch'
import { Text } from '../ui/components/Text'
import { CheckGlyph, ChevronRightGlyph } from '../ui/glyphs'
import { Icon } from '../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'

const DOT_CLASS = { warning: 'bg-warning', danger: 'bg-danger' } as const

export function McpListRow(props: {
  title: string
  subtitle?: string
  /** 0 wraps in full, for Orca's own sentences. */
  subtitleLines?: 0 | 1 | 2 | 3
  subtitleTone?: 'muted' | 'danger'
  /** The tray's status dot on the subtitle's first line: warning needs the user, danger failed. */
  dot?: 'warning' | 'danger'
  leading?: Extract<ListRowLeading, { kind: 'icon' | 'custom' }>
  tone?: 'default' | 'action'
  value?: string
  valueTone?: 'muted' | 'brand'
  status?: { label: string; tone: StatusTone }
  navigates?: boolean
  selected?: boolean
  /** A choice row: radio for one of many, checkbox for any of many; checked follows `selected`. */
  role?: 'radio' | 'checkbox'
  toggle?: Omit<SwitchProps, 'accessibilityLabel'> & { accessibilityLabel?: string }
  trailing?: ReactNode
  /** Its own work is out: the row takes no taps and says it's busy. */
  busy?: boolean
  disabled?: boolean
  onPress?: () => void
  accessibilityLabel?: string
}) {
  const colors = useUiColors()
  const separator = use(ListRowSeparatorContext)
  const { title, subtitle, leading, toggle, value, disabled = false, busy = false } = props
  const twoLine = subtitle !== undefined
  const interactive = (props.onPress !== undefined || toggle !== undefined) && !disabled
  const onRowPress =
    props.onPress ??
    (toggle && !toggle.pending ? () => toggle.onValueChange(!toggle.value) : undefined)
  const leadingColor = disabled ? colors.faintForeground : colors.mutedForeground
  const content = (pressed: boolean) => (
    <MotionSurface
      className="min-h-11 flex-row items-center gap-3 px-4 py-3"
      style={pressFillStyle(pressed && interactive, colors.fillPressed)}
    >
      {leading?.kind === 'icon' ? (
        <Icon icon={leading.icon} size={20} color={leadingColor} />
      ) : null}
      {leading?.kind === 'custom' ? (
        <View className={leading.width === 40 ? 'w-10' : 'w-6'}>{leading.node}</View>
      ) : null}
      <View className="min-w-0 flex-1">
        <Text
          variant={twoLine ? 'headline' : 'body'}
          tone={disabled ? 'faint' : props.tone === 'action' ? 'brand' : 'foreground'}
          numberOfLines={1}
        >
          {title}
        </Text>
        {twoLine ? (
          <View className="flex-row gap-1.5">
            {props.dot ? (
              <View className={cn('mt-1.5 size-2 rounded-full', DOT_CLASS[props.dot])} />
            ) : null}
            <Text
              variant="subhead"
              tone={disabled ? 'faint' : (props.subtitleTone ?? 'muted')}
              numberOfLines={props.subtitleLines ?? 1}
              className="min-w-0 flex-1"
            >
              {subtitle}
            </Text>
          </View>
        ) : null}
      </View>
      {props.status ? <StatusBadge label={props.status.label} tone={props.status.tone} /> : null}
      {value !== undefined ? (
        <Text
          tone={disabled ? 'faint' : (props.valueTone ?? 'muted')}
          numberOfLines={1}
          className="max-w-[60%] shrink"
        >
          {value}
        </Text>
      ) : null}
      {props.trailing}
      {toggle ? (
        <Switch
          value={toggle.value}
          onValueChange={toggle.onValueChange}
          disabled={disabled || toggle.disabled}
          pending={toggle.pending}
          accessibilityLabel={toggle.accessibilityLabel ?? title}
        />
      ) : null}
      {props.selected ? <Icon icon={CheckGlyph} size={20} color={colors.brandText} /> : null}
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
  if (!interactive) {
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
  const checked = props.role ? props.selected === true : toggle?.value
  return (
    <Pressable
      accessibilityRole={props.role ?? (toggle ? 'switch' : 'button')}
      accessibilityLabel={props.accessibilityLabel ?? (value ? `${title}, ${value}` : title)}
      accessibilityState={{
        disabled: busy || undefined,
        busy: busy || undefined,
        selected: props.selected || undefined,
        checked
      }}
      onPress={onRowPress}
      disabled={busy || toggle?.pending}
    >
      {({ pressed }) => content(pressed)}
    </Pressable>
  )
}
