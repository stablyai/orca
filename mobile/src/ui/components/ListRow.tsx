import { createContext, use, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import { CheckGlyph, ChevronRightGlyph } from '../glyphs'
import { Icon, type UiIcon } from '../icon'
import { MotionSurface, Pressable, View } from '../primitives'
import { pressFillStyle } from '../press'
import { useUiColors } from '../theme/use-ui-colors'
import { StatusBadge, type StatusTone } from './Badge'
import { Switch, type SwitchProps } from './Switch'
import { Text } from './Text'

// Paper Components › ListRow (UIListContentConfiguration cells, M3 list anatomy).
// One line: 12 + 22 + 12. Two line: 12 + 22 + 20 + 12 = 66, title semibold, subtitle muted.
// The row draws no background of its own; its section does.

export type ListRowLeading =
  // 20 icon in muted, for settings-style rows.
  | { kind: 'icon'; icon: UiIcon }
  // An empty 20 slot, so an action row's text lines up with icon rows in the same card.
  | { kind: 'iconSpace' }
  // 40 tile (fill, radius md) holding a 20 icon, for collection rows.
  | { kind: 'tile'; icon: UiIcon }
  // Any 40 leading element: an Avatar, an agent mark.
  | { kind: 'custom'; node: ReactNode; width: 24 | 40 }

export type ListRowTone = 'default' | 'action' | 'destructive'

export type ListRowProps = {
  title: string
  subtitle?: string
  // A long subtitle may take two lines; the row grows to 86.
  subtitleLines?: 1 | 2
  leading?: ListRowLeading
  tone?: ListRowTone
  // Trailing detail in muted (one-line rows), before the chevron.
  value?: string
  // Pushes a page or opens a picker: a faint 20 chevron.
  navigates?: boolean
  // The current choice in a single-choice list: a brand-text 20 checkmark.
  selected?: boolean
  // A switch trails; the whole row toggles it.
  toggle?: Omit<SwitchProps, 'accessibilityLabel'> & { accessibilityLabel?: string }
  // Two-line rows: footnote time at the top right, with an optional soft status under it.
  meta?: string
  status?: { label: string; tone: StatusTone }
  // Anything else at the trailing edge (a count badge, a button).
  trailing?: ReactNode
  onPress?: () => void
  onLongPress?: () => void
  // A choice in a single- or multi-select list announces as a radio or checkbox (`selected` is its
  // state); a row that opens a URL announces as a link.
  role?: 'button' | 'radio' | 'checkbox' | 'link'
  disabled?: boolean
  accessibilityLabel?: string
  accessibilityHint?: string
  testID?: string
}

// Set by ListSection: whether this row draws the hairline under it.
export const ListRowSeparatorContext = createContext(false)

const LEADING_WIDTH = { icon: 20, iconSpace: 20, tile: 40 } as const
const ROW_INSET = 16
const LEADING_GAP = 12

function leadingWidth(leading: ListRowLeading | undefined): number {
  if (!leading) {
    return 0
  }
  return leading.kind === 'custom' ? leading.width : LEADING_WIDTH[leading.kind]
}

// Where the text starts, which is also where the separator starts.
export function listRowTextInset(leading: ListRowLeading | undefined): number {
  const width = leadingWidth(leading)
  return width === 0 ? ROW_INSET : ROW_INSET + width + LEADING_GAP
}

export function ListRow({
  title,
  subtitle,
  subtitleLines = 1,
  leading,
  tone = 'default',
  value,
  navigates = false,
  selected = false,
  toggle,
  meta,
  status,
  trailing,
  onPress,
  onLongPress,
  role = 'button',
  disabled = false,
  accessibilityLabel,
  accessibilityHint,
  testID
}: ListRowProps) {
  const colors = useUiColors()
  const separator = use(ListRowSeparatorContext)
  const twoLine = subtitle !== undefined
  const titleTone = disabled
    ? 'faint'
    : tone === 'action'
      ? 'brand'
      : tone === 'destructive'
        ? 'danger'
        : 'foreground'
  const interactive =
    (onPress !== undefined || onLongPress !== undefined || toggle !== undefined) && !disabled
  const onRowPress =
    onPress ?? (toggle && !toggle.pending ? () => toggle.onValueChange(!toggle.value) : undefined)

  const content = (pressed: boolean) => (
    <MotionSurface
      className="min-h-11 flex-row items-center gap-3 px-4 py-3"
      style={pressFillStyle(pressed && interactive, colors.fillPressed)}
    >
      {leading ? (
        <ListRowLeadingSlot
          leading={leading}
          color={disabled ? colors.faintForeground : colors.mutedForeground}
        />
      ) : null}
      <View className="min-w-0 flex-1">
        <Text variant={twoLine ? 'headline' : 'body'} tone={titleTone} numberOfLines={1}>
          {title}
        </Text>
        {twoLine ? (
          <Text variant="subhead" tone={disabled ? 'faint' : 'muted'} numberOfLines={subtitleLines}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {meta !== undefined || status ? (
        <View className="items-end gap-0.5 self-start pt-0.5">
          {meta !== undefined ? (
            <Text variant="footnote" tone="muted" numberOfLines={1}>
              {meta}
            </Text>
          ) : null}
          {status ? <StatusBadge label={status.label} tone={status.tone} /> : null}
        </View>
      ) : null}
      {value !== undefined ? (
        <Text
          variant="body"
          tone={disabled ? 'faint' : 'muted'}
          numberOfLines={1}
          className="max-w-[60%] shrink"
        >
          {value}
        </Text>
      ) : null}
      {trailing}
      {toggle ? (
        <Switch
          value={toggle.value}
          onValueChange={toggle.onValueChange}
          disabled={disabled || toggle.disabled}
          pending={toggle.pending}
          accessibilityLabel={toggle.accessibilityLabel ?? title}
          testID={toggle.testID}
        />
      ) : null}
      {selected ? <Icon icon={CheckGlyph} size={20} color={colors.brandText} /> : null}
      {navigates ? (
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
        accessible={accessibilityLabel !== undefined}
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled }}
        testID={testID}
      >
        {content(false)}
      </View>
    )
  }
  return (
    <Pressable
      accessibilityRole={toggle ? 'switch' : role}
      accessibilityLabel={accessibilityLabel ?? (value ? `${title}, ${value}` : title)}
      accessibilityHint={accessibilityHint}
      accessibilityState={{
        disabled,
        selected: role === 'radio' || role === 'checkbox' ? undefined : selected || undefined,
        checked: toggle
          ? toggle.value
          : role === 'radio' || role === 'checkbox'
            ? selected
            : undefined
      }}
      onPress={onRowPress}
      onLongPress={onLongPress}
      disabled={disabled || toggle?.pending}
      testID={testID}
    >
      {({ pressed }) => content(pressed)}
    </Pressable>
  )
}

function ListRowLeadingSlot({ leading, color }: { leading: ListRowLeading; color: string }) {
  switch (leading.kind) {
    case 'icon':
      return <Icon icon={leading.icon} size={20} color={color} />
    case 'iconSpace':
      return <View className="size-5" />
    case 'tile':
      return (
        <View className="size-10 items-center justify-center rounded-md bg-fill">
          <Icon icon={leading.icon} size={20} color={color} />
        </View>
      )
    case 'custom':
      return <View className={leading.width === 40 ? 'w-10' : 'w-6'}>{leading.node}</View>
  }
}
