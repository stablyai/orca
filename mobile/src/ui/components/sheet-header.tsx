import { CloseGlyph } from '../glyphs'
import { Icon } from '../icon'
import { cn, MotionSurface, Pressable, View } from '../primitives'
import { pressFillStyle } from '../press'
import { PRESS_OPACITY } from '../motion'
import { useUiColors } from '../theme/use-ui-colors'
import { Text } from './Text'

// Paper Components › Sheet: the form header (Cancel · title · verb) and the picker header (✕ · title).

// Paper's own glyphs (24 grid, stroke 1.5), drawn rather than swapped for a library look-alike.

export type SheetHeaderAction = { label: string; onPress: () => void; disabled?: boolean }

export type SheetHeaderProps =
  // Form sheet: Cancel leading, one verb trailing (faint until the form is valid).
  | { kind: 'form'; title: string; cancel: SheetHeaderAction; confirm?: SheetHeaderAction }
  // Picker sheet: ✕ leading, nothing trailing; picking a row closes it.
  | { kind: 'picker'; title: string; onClose: () => void; closeLabel: string }

export function SheetHeader(props: SheetHeaderProps) {
  const colors = useUiColors()
  const title = (
    <Text
      variant="headline"
      numberOfLines={1}
      accessibilityRole="header"
      className="min-w-0 flex-1 text-center"
    >
      {props.title}
    </Text>
  )
  if (props.kind === 'picker') {
    return (
      <View className="h-11 flex-row items-center gap-2 px-2.5">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.closeLabel}
          onPress={props.onClose}
          className="size-11 items-center justify-center"
        >
          {({ pressed }) => (
            <MotionSurface
              className="size-8 items-center justify-center rounded-full"
              style={pressFillStyle(pressed, colors.fillPressed, colors.fill)}
            >
              <Icon icon={CloseGlyph} size={20} color={colors.mutedForeground} />
            </MotionSurface>
          )}
        </Pressable>
        {title}
        <View className="w-11" />
      </View>
    )
  }
  return (
    <View className="h-11 flex-row items-center gap-2 px-4">
      <SheetTextAction action={props.cancel} trailing={false} />
      {title}
      {props.confirm ? (
        <SheetTextAction action={props.confirm} trailing />
      ) : (
        <View className="w-18" />
      )}
    </View>
  )
}

function SheetTextAction({ action, trailing }: { action: SheetHeaderAction; trailing: boolean }) {
  const disabled = action.disabled === true
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={action.label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={action.onPress}
      className={cn('h-11 w-18 justify-center', trailing && 'items-end')}
    >
      {({ pressed }) => (
        <Text
          variant={trailing ? 'headline' : 'body'}
          tone={!trailing ? 'foreground' : disabled ? 'faint' : 'brand'}
          numberOfLines={1}
          style={{ opacity: pressed ? PRESS_OPACITY : 1 }}
        >
          {action.label}
        </Text>
      )}
    </Pressable>
  )
}
