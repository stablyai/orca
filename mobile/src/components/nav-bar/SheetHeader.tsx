import { Fragment, isValidElement, type ReactNode } from 'react'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { ChevronLeftGlyph, CloseGlyph } from '../../ui/glyphs'
import { Icon, type UiIcon } from '../../ui/icon'
import { PRESS_OPACITY } from '../../ui/motion'
import { pressFillStyle } from '../../ui/press'
import { ActivityIndicator, cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { NavBarButtonOnSheetContext } from './NavBarButton'
import { useSheetPageTop } from './sheet-page-scroll'

type SheetTextAction = { label: string; onPress: () => void; disabled?: boolean; busy?: boolean }

type SheetHeaderProps = {
  /** Text, or Text-compatible nodes such as a fork's marked name. */
  title: ReactNode
  /** What a screen reader hears for a title that is not plain text. */
  titleAccessibilityLabel?: string
  /** A small mark before the title, e.g. a group's faces, as NavBar's. */
  titleLeading?: ReactNode
  titleAboveActions?: boolean
  subtitle?: string
  /** What a screen reader hears for the subtitle, e.g. a time in full. */
  subtitleAccessibilityLabel?: string
  /** "Cancel" or "Reset"; omit for a plain list sheet. */
  leading?: SheetTextAction
  /** A back chevron instead of a leading text action, on a page pushed inside the sheet. */
  onBack?: { label: string; onPress: () => void; size?: number; disabled?: boolean }
  /** One NavBarButton in the leading slot, for a sheet with no back or text action there. */
  leadingButton?: ReactNode
  /** "Done" or the sheet's commit, in bold. */
  trailing?: SheetTextAction
  /** A close button instead of a text action, for sheets that only show things. */
  onClose?: () => void
  /** Up to two NavBarButtons instead of a trailing text action, for a sheet whose actions are icons. */
  trailingButtons?: ReactNode
}

/** A single round button, not a fragment of two. */
function oneButton(node: ReactNode): boolean {
  return isValidElement(node) && node.type !== Fragment
}

// Paper Components › Sheet: the form header (Cancel · title · verb, 72 sides) and the picker header
// (✕ leading in a 44 box, title centred). It sits inside the sheet's 16 inset, so it adds none.
export function SheetHeader({
  title,
  titleLeading,
  titleAccessibilityLabel,
  subtitle,
  subtitleAccessibilityLabel,
  leading,
  onBack,
  leadingButton,
  trailing,
  onClose,
  trailingButtons,
  titleAboveActions
}: SheetHeaderProps) {
  const t = useMobileTranslation()
  useSheetPageTop(typeof title === 'string' ? title : (titleAccessibilityLabel ?? ''))
  // ✕ leads, as Paper's picker sheet draws it, unless the leading slot is taken.
  const closeLeads = onClose !== undefined && !trailing && !trailingButtons && !leading && !onBack
  const closeTrails = onClose !== undefined && !trailing && !trailingButtons && !closeLeads
  // Sides as narrow as one round button when that's all either holds, so the title gets the room.
  const narrow =
    !leading &&
    !trailing &&
    (leadingButton === undefined || oneButton(leadingButton)) &&
    (trailingButtons === undefined || oneButton(trailingButtons))
  // Two round buttons side by side need 36 + 8 + 36.
  const twoButtons =
    (trailingButtons !== undefined && !oneButton(trailingButtons)) ||
    (leadingButton !== undefined && !oneButton(leadingButton))
  const side = cn('flex-row items-center gap-2', narrow ? 'w-11' : twoButtons ? 'w-21' : 'w-18')
  const closeLabel = t('components.sheetHeader.close', 'Close')
  const titleText = (
    <Text
      variant="headline"
      numberOfLines={1}
      accessibilityRole="header"
      accessibilityLabel={titleAccessibilityLabel}
      className={titleLeading ? 'shrink text-center' : 'text-center'}
    >
      {title}
    </Text>
  )
  const subtitleText =
    subtitle !== undefined ? (
      <Text
        variant="caption"
        tone="muted"
        numberOfLines={1}
        accessibilityLabel={subtitleAccessibilityLabel}
        className="text-center"
      >
        {subtitle}
      </Text>
    ) : null
  return (
    <NavBarButtonOnSheetContext value={true}>
      <View>
        {titleAboveActions ? (
          <View className="items-center px-3 pt-2">
            {titleText}
            {subtitleText}
          </View>
        ) : null}
        <View className="h-11 flex-row items-center gap-2">
          <View className={side}>
            {leading ? (
              <TextAction action={leading} emphasis={false} />
            ) : onBack ? (
              <RoundButton
                icon={ChevronLeftGlyph}
                label={onBack.label}
                onPress={onBack.onPress}
                disabled={onBack.disabled}
                edge="leading"
              />
            ) : closeLeads ? (
              <RoundButton icon={CloseGlyph} label={closeLabel} onPress={onClose} edge="leading" />
            ) : (
              (leadingButton ?? null)
            )}
          </View>
          {!titleAboveActions ? (
            <View className="min-w-0 flex-1 items-center">
              {title && titleLeading ? (
                <View className="max-w-full flex-row items-center gap-1">
                  {titleLeading}
                  {titleText}
                </View>
              ) : title ? (
                titleText
              ) : null}
              {subtitleText}
            </View>
          ) : (
            <View className="flex-1" />
          )}
          <View className={cn(side, 'justify-end')}>
            {trailing ? <TextAction action={trailing} emphasis /> : (trailingButtons ?? null)}
            {closeTrails ? (
              <RoundButton icon={CloseGlyph} label={closeLabel} onPress={onClose} edge="trailing" />
            ) : null}
          </View>
        </View>
      </View>
    </NavBarButtonOnSheetContext>
  )
}

// Paper's sheet close button: a 32 fill circle with a 20 muted glyph in a 44 box. The box hangs 6
// past the sheet's inset so the circle lines up with it.
function RoundButton({
  icon,
  label,
  onPress,
  disabled = false,
  edge
}: {
  icon: UiIcon
  label: string
  onPress: (() => void) | undefined
  disabled?: boolean
  edge: 'leading' | 'trailing'
}) {
  const colors = useUiColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className={cn(
        'size-11 items-center justify-center',
        edge === 'leading' ? '-ml-1.5' : '-mr-1.5'
      )}
    >
      {({ pressed }) => (
        <MotionSurface
          className="size-8 items-center justify-center rounded-full"
          style={pressFillStyle(pressed, colors.fillPressed, colors.fill)}
        >
          <Icon
            icon={icon}
            size={20}
            color={disabled ? colors.faintForeground : colors.mutedForeground}
          />
        </MotionSurface>
      )}
    </Pressable>
  )
}

// Leading: body in foreground. Trailing (the verb): semibold brand, faint until it can run.
function TextAction({ action, emphasis }: { action: SheetTextAction; emphasis: boolean }) {
  const colors = useUiColors()
  const disabled = action.disabled === true
  return (
    <Pressable
      onPress={action.onPress}
      disabled={action.disabled || action.busy}
      accessibilityRole="button"
      accessibilityLabel={action.label}
      accessibilityState={{ disabled, busy: action.busy === true }}
      className={cn('h-11 min-w-0 flex-1 justify-center', emphasis && 'items-end')}
    >
      {({ pressed }) =>
        action.busy ? (
          <ActivityIndicator size="small" color={colors.mutedForeground} />
        ) : (
          <Text
            variant={emphasis ? 'headline' : 'body'}
            tone={disabled ? 'faint' : emphasis ? 'brand' : 'foreground'}
            numberOfLines={1}
            style={{ opacity: pressed ? PRESS_OPACITY : 1 }}
          >
            {action.label}
          </Text>
        )
      }
    </Pressable>
  )
}
