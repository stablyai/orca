import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react-native'
import { triggerMediumImpact, triggerSelection } from '../../platform/haptics/haptics'
import { CheckGlyph, ChevronRightGlyph } from '../../ui/glyphs'
import { Icon, type UiIcon } from '../../ui/icon'
import { pressFillStyle } from '../../ui/press'
import { ActivityIndicator, cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { useUiColors } from '../../ui/theme/use-ui-colors'

// The rows the old sheets draw, as Paper draws them on a sheet: full-bleed 44 rows (11 + 22 + 11)
// with 0.5 separators inset to the text, groups split by an 8 pt fill band (Paper Menu, Sheet).

// Rows run edge to edge; the sheet keeps its content 16 in.
export function SheetRows({ children, className }: { children: ReactNode; className?: string }) {
  return <View className={cn('-mx-4', className)}>{children}</View>
}

// Paper Menu: the band between groups.
export function SheetGroupBand() {
  return <View className="h-2 bg-fill" />
}

// Paper Sheet / Menu: a hairline between rows, starting where the row's text does.
export function SheetRowSeparator({ leadingIcon = false }: { leadingIcon?: boolean }) {
  return (
    <View className={leadingIcon ? 'pl-12' : 'pl-4'}>
      <View className="h-[0.5px] bg-separator" />
    </View>
  )
}

// Paper Sheet › picker row: tap picks, the current one carries a brand check.
export function SheetOptionRow({
  label,
  subtitle,
  leading,
  selected,
  disabled = false,
  accessibilityRole = 'radio',
  onPress,
  onLongPress
}: {
  label: string
  subtitle?: string
  leading?: ReactNode
  selected: boolean
  disabled?: boolean
  accessibilityRole?: 'radio' | 'button'
  onPress: () => void
  onLongPress?: () => void
}) {
  const colors = useUiColors()
  return (
    <Pressable
      accessibilityRole={accessibilityRole}
      accessibilityLabel={label}
      accessibilityState={{ disabled, checked: selected, selected }}
      disabled={disabled}
      onPress={() => {
        // Picking a new option ticks; re-tapping the picked one doesn't.
        if (!selected) {
          triggerSelection()
        }
        onPress()
      }}
      onLongPress={
        onLongPress
          ? () => {
              triggerMediumImpact()
              onLongPress()
            }
          : undefined
      }
      delayLongPress={onLongPress ? 400 : undefined}
    >
      {({ pressed }) => (
        <MotionSurface
          className="min-h-11 flex-row items-center gap-3 px-4 py-[11px]"
          style={pressFillStyle(pressed && !disabled, colors.fillPressed)}
        >
          {leading ? <View className={disabled ? 'opacity-50' : undefined}>{leading}</View> : null}
          <View className="min-w-0 flex-1">
            <Text numberOfLines={1} tone={disabled ? 'faint' : 'foreground'}>
              {label}
            </Text>
            {subtitle ? (
              <Text variant="subhead" tone={disabled ? 'faint' : 'muted'} numberOfLines={1}>
                {subtitle}
              </Text>
            ) : null}
          </View>
          {selected ? (
            <Icon icon={CheckGlyph} size={20} color={colors.brandText} />
          ) : (
            <View className="w-5" />
          )}
        </MotionSurface>
      )}
    </Pressable>
  )
}

// Paper Menu › pull-down row on a sheet: label leading, its icon trailing in the label's colour,
// destructive in danger. A hint, a short status, a check, a chevron and a spinner are the old
// sheet's extras, drawn in Paper's muted and faint.
export function SheetActionRow({
  label,
  accessibilityLabel,
  hint,
  showHint = true,
  hintLines = 2,
  status,
  icon,
  renderIcon,
  checked,
  navigates = false,
  destructive = false,
  accent = false,
  disabled = false,
  loading = false,
  role = 'button',
  interactive = true,
  onPress
}: {
  label: string
  // Replaces the label (and status) a screen reader hears.
  accessibilityLabel?: string
  hint?: string
  // False keeps the hint for screen readers only.
  showHint?: boolean
  hintLines?: number
  status?: string
  icon?: LucideIcon | UiIcon
  renderIcon?: () => ReactNode
  checked?: boolean
  navigates?: boolean
  destructive?: boolean
  // A row that adds something (e.g. "Add project…"): brand text.
  accent?: boolean
  disabled?: boolean
  loading?: boolean
  role?: 'button' | 'menuitem'
  // False while its menu fades out: no presses, no change of look.
  interactive?: boolean
  onPress: () => void
}) {
  const colors = useUiColors()
  const inert = disabled || loading
  const tone = disabled ? 'faint' : destructive ? 'danger' : accent ? 'brand' : 'foreground'
  const color = disabled
    ? colors.faintForeground
    : destructive
      ? colors.dangerText
      : accent
        ? colors.brandText
        : colors.foreground
  const trailingIcon = checked ? CheckGlyph : icon
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel ?? (status ? `${label}, ${status}` : label)}
      accessibilityHint={hint}
      accessibilityState={{
        disabled: inert,
        busy: loading,
        ...(checked !== undefined && { checked, selected: checked })
      }}
      disabled={inert || !interactive}
      onPress={onPress}
    >
      {({ pressed }) => (
        <MotionSurface
          className="min-h-11 flex-row items-center gap-8 px-4 py-[11px]"
          style={pressFillStyle(pressed && !inert, colors.fillPressed)}
        >
          {/* Grows rather than flex-1: a pull-down menu hugs its rows. */}
          <View className="min-w-0 shrink grow">
            <Text tone={tone} numberOfLines={1}>
              {label}
            </Text>
            {hint && showHint ? (
              <Text variant="subhead" tone={disabled ? 'faint' : 'muted'} numberOfLines={hintLines}>
                {hint}
              </Text>
            ) : null}
          </View>
          <View className="shrink-0 flex-row items-center gap-3">
            {status ? (
              <Text tone={disabled ? 'faint' : 'muted'} numberOfLines={1}>
                {status}
              </Text>
            ) : null}
            {loading ? (
              <ActivityIndicator size="small" color={colors.mutedForeground} />
            ) : trailingIcon ? (
              <Icon icon={trailingIcon} size={20} color={color} />
            ) : renderIcon ? (
              <View className={disabled ? 'opacity-50' : undefined}>{renderIcon()}</View>
            ) : null}
            {navigates ? (
              <Icon icon={ChevronRightGlyph} size={20} color={colors.faintForeground} />
            ) : null}
          </View>
        </MotionSurface>
      )}
    </Pressable>
  )
}

// Paper Dialog › action sheet's Cancel: 52 tall, semibold, centred, after its own band.
export function SheetCancelRow({ label, onPress }: { label: string; onPress: () => void }) {
  const colors = useUiColors()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}>
      {({ pressed }) => (
        <MotionSurface
          className="h-13 items-center justify-center px-4"
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          <Text variant="headline" numberOfLines={1}>
            {label}
          </Text>
        </MotionSurface>
      )}
    </Pressable>
  )
}
