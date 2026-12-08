import type { ReactNode } from 'react'
import {
  Pressable,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type TextStyle
} from 'react-native'
import { triggerMediumImpact, triggerSelection } from '../../platform/haptics/haptics'
import { Text } from '../../ui/components/Text'
import { CheckGlyph, ChevronRightGlyph } from '../../ui/glyphs'
import { Icon } from '../../ui/icon'
import { pressFillStyle } from '../../ui/press'
import { cn, MotionSurface, Text as CssText, View } from '../../ui/primitives'
import { fontWeights, textStyles, type UiColors } from '../../ui/theme/tokens'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { MiddleEllipsisText } from '../text/MiddleEllipsisText'
import { usePressedState } from '../controls/press-feedback'

// Imported only through ListGroup, so it shares ListGroup's page chunk.
export const LIST_ROW_PADDING = 16
// Paper ListSection: a 20 icon leads settings rows, 12 before the text.
export const LIST_LEADING_SLOT = 20
/** Where hairlines start in a group whose rows carry a leading icon, so they line up with the text. */
export const LIST_LEADING_INSET = LIST_ROW_PADDING + LIST_LEADING_SLOT + 12
/** A face or app mark leading a row: agents, people, import sources (Paper's 40 row avatar). */
export const LIST_FACE_SLOT = 40
/** Where hairlines and text start in a group whose rows lead with a face. */
export const LIST_FACE_INSET = LIST_ROW_PADDING + LIST_FACE_SLOT + 12
// react-native-css has no class for font-variant-numeric.
export const TABULAR_NUMS = { fontVariant: ['tabular-nums'] } satisfies TextStyle

type ListRowProps = {
  title: string
  /** The title is a sentence (a fact, a message) and wraps rather than cutting off. */
  wrapTitle?: boolean
  /** With wrapTitle, the most lines it wraps to before it cuts off. */
  titleLines?: number
  /** A long title loses its middle; 'email' keeps the name before "@", which tells same-domain accounts apart. */
  titleEllipsis?: 'middle' | 'email'
  subtitle?: string
  /** The subtitle is code, e.g. a command, and is set in the monospace face. */
  subtitleMono?: boolean
  /** A subtitle that is a status to act on, e.g. "Needs sign-in", in its tone's colour. */
  subtitleColor?: string
  /** A status after the subtitle on its line, in its tone's colour: "Daily at 9 AM · Needs sign-in". */
  subtitleNote?: { text: string; color: string }
  /** A status before the subtitle, in its tone's colour, kept when a long subtitle cuts: "Checks failed · acme-web #482". */
  subtitleLead?: { text: string; color: string }
  /** A muted mark in a fixed-width column before the title, e.g. a step's number. */
  marker?: string
  /** A muted mark inline before the title, e.g. an item's `#35`, so titles keep one start. */
  titlePrefix?: string
  /** Lines the subtitle may take before it cuts; two by default. */
  subtitleLines?: number
  /** A small mark before the subtitle, e.g. the agent a row runs. */
  subtitleIcon?: ReactNode
  /** Richer content under the title, e.g. usage bars or a coloured status line. */
  detail?: ReactNode
  /** A slot for an icon or a status dot, 24 pt wide or as wide as its content. */
  leading?: ReactNode
  /** 'firstLine' sits the leading slot on the title's line instead of the row's middle, for rows of three or more lines. */
  leadingAlign?: 'center' | 'firstLine'
  /** The current value in grey, e.g. "This computer". */
  value?: string
  /** A value that is a status, e.g. "2 failing", in its tone's colour. */
  valueColor?: string
  /** A small mark before the value, e.g. an agent's logo. */
  valueIcon?: ReactNode
  /** Anything after the value: a switch, a badge, a spinner. */
  accessory?: ReactNode
  /** Draws ›: the row pushes another page, or a page inside its sheet. */
  navigates?: boolean
  /** Draws ⇕: the row opens a picker for its value over this page. */
  picker?: boolean
  /** Draws a check: the row is the picked option. */
  selected?: boolean
  /** A checkbox row that draws its own tick: its state for screen readers. */
  checked?: boolean
  /** A row that shows or hides content under it: its state for screen readers. */
  expanded?: boolean
  destructive?: boolean
  /** An action, not a setting (e.g. "Open sign-in page"): the title in the accent, like Home's "Pair a desktop". */
  accent?: boolean
  /** 'settings' (default) keeps the title at 400; 'content' (an item in a list of things) sets it at 500. */
  emphasis?: 'settings' | 'content'
  /** Something new to read: true sets the title semibold, false (read) medium, so the two stay apart. */
  strong?: boolean
  onPress?: () => void
  onLongPress?: () => void
  disabled?: boolean
  /** Working on a press: stops taking taps without the disabled dimming. */
  busy?: boolean
  /** Groups a non-pressable row into one accessible element with `accessibilityLabel`; omit when children carry independent content or controls. */
  accessible?: boolean
  accessibilityLabel?: string
  accessibilityRole?: 'button' | 'link' | 'radio' | 'checkbox' | 'switch'
  /** What a screen reader offers beside the press, e.g. a swipe's action. */
  accessibilityActions?: AccessibilityActionInfo[]
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void
  testID?: string
}

/** One row of a grouped list (Paper ListRow): 46 pt on one line, 66 with a subtitle, with a trailing value, chevron or check. */
export function ListRow({
  title,
  wrapTitle = false,
  titleLines,
  titleEllipsis,
  subtitle,
  subtitleMono = false,
  subtitleColor,
  subtitleNote,
  subtitleLead,
  marker,
  titlePrefix,
  subtitleLines = 2,
  subtitleIcon,
  detail,
  leading,
  leadingAlign = 'center',
  value,
  valueColor,
  valueIcon,
  accessory,
  navigates = false,
  picker = false,
  selected,
  checked,
  expanded,
  destructive = false,
  accent = false,
  strong,
  onPress,
  onLongPress,
  disabled = false,
  busy = false,
  accessible,
  accessibilityLabel,
  accessibilityRole,
  accessibilityActions,
  onAccessibilityAction,
  testID
}: ListRowProps) {
  const colors = useUiColors()
  const press = usePressedState()
  const inertState = { disabled: disabled || busy, ...(busy && { busy }) }
  const twoLine = subtitle !== undefined
  // Paper: one-line titles are body, two-line titles semibold; a row that tracks unread drops to
  // medium once read, so unread stays visible. `emphasis` has no Paper weight.
  const weight: TitleWeight =
    strong === true ? 'semibold' : strong === false ? 'medium' : twoLine ? 'semibold' : 'regular'
  const titleTone = disabled ? 'faint' : destructive ? 'danger' : accent ? 'brand' : 'foreground'
  const quiet = disabled ? 'faint' : 'muted'
  // Caller nodes can't be recoloured, so they take the Paper Switch's disabled dim instead.
  const dim = disabled ? 'opacity-50' : undefined
  const main = (
    <View className="min-w-0 flex-1">
      {titleEllipsis && !wrapTitle && titlePrefix === undefined ? (
        <MiddleEllipsisText
          style={titleTextStyle(colors, weight, titleTone)}
          text={title}
          email={titleEllipsis === 'email'}
        />
      ) : (
        <Text
          variant="body"
          weight={weight}
          tone={titleTone}
          numberOfLines={wrapTitle ? titleLines : 1}
        >
          {titlePrefix !== undefined ? (
            <CssText className="text-muted-foreground" style={TABULAR_NUMS}>
              {`${titlePrefix} `}
            </CssText>
          ) : null}
          {title}
        </Text>
      )}
      {subtitle !== undefined ? (
        <WithIcon icon={subtitleIcon}>
          <Text
            variant={subtitleMono ? 'mono' : 'subhead'}
            tone={subtitleColor !== undefined ? 'inherit' : quiet}
            style={subtitleColor !== undefined ? { color: subtitleColor } : undefined}
            className="shrink"
            numberOfLines={subtitleLines}
          >
            {subtitleLead ? (
              <>
                <CssText style={{ color: subtitleLead.color }}>{subtitleLead.text}</CssText>
                {' · '}
              </>
            ) : null}
            {subtitle}
            {subtitleNote ? (
              <CssText style={{ color: subtitleNote.color }}>{` · ${subtitleNote.text}`}</CssText>
            ) : null}
          </Text>
        </WithIcon>
      ) : null}
      {detail !== undefined && detail !== null ? (
        <View className={cn('mt-0.5', dim)}>{detail}</View>
      ) : null}
    </View>
  )
  const content = (
    <>
      {leading !== undefined ? (
        <View
          className={cn(
            'min-w-5 items-center justify-center',
            leadingAlign === 'firstLine' && 'h-[22px] self-start',
            dim
          )}
        >
          {leading}
        </View>
      ) : null}
      {marker !== undefined ? (
        <View className="min-w-0 flex-1 flex-row items-start">
          <Text
            variant="body"
            tone={quiet}
            numberOfLines={1}
            className="min-w-12 pr-2"
            style={TABULAR_NUMS}
          >
            {marker}
          </Text>
          {main}
        </View>
      ) : (
        main
      )}
      {value !== undefined ? (
        <WithIcon icon={valueIcon} shrink>
          <Text
            variant="body"
            tone={valueColor !== undefined && !disabled ? 'inherit' : quiet}
            style={valueColor !== undefined && !disabled ? { color: valueColor } : undefined}
            className="max-w-[60%] shrink"
            numberOfLines={1}
          >
            {value}
          </Text>
        </WithIcon>
      ) : null}
      {accessory !== undefined && accessory !== null ? (
        dim ? (
          <View className={dim}>{accessory}</View>
        ) : (
          accessory
        )
      ) : null}
      {selected ? <Icon icon={CheckGlyph} size={20} color={colors.brandText} /> : null}
      {selected === false ? <View className="w-5" /> : null}
      {navigates || picker ? (
        <Icon icon={ChevronRightGlyph} size={20} color={colors.faintForeground} />
      ) : null}
    </>
  )
  const rowClass = 'min-h-11 flex-row items-center gap-3 px-4 py-3'
  if (onPress === undefined) {
    return (
      <View
        className={rowClass}
        accessible={accessible}
        accessibilityLabel={accessible ? accessibilityLabel : undefined}
        accessibilityState={accessible && disabled ? { disabled: true } : undefined}
        accessibilityActions={accessible ? accessibilityActions : undefined}
        onAccessibilityAction={accessible ? onAccessibilityAction : undefined}
        testID={testID}
      >
        {content}
      </View>
    )
  }
  return (
    <Pressable
      onPress={() => {
        // Picking a new option ticks; re-tapping the picked one or opening a screen doesn't.
        if (selected === false || checked !== undefined) {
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
      disabled={inertState.disabled}
      accessibilityRole={accessibilityRole ?? (selected === undefined ? 'button' : 'radio')}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      accessibilityLabel={accessibilityLabel ?? (value ? `${title}, ${value}` : title)}
      accessibilityState={
        selected === undefined
          ? {
              ...inertState,
              ...(checked !== undefined && { checked }),
              ...(expanded !== undefined && { expanded })
            }
          : { ...inertState, checked: selected, selected }
      }
      testID={testID}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
    >
      <MotionSurface className={rowClass} style={pressFillStyle(press.pressed, colors.fillPressed)}>
        {content}
      </MotionSurface>
    </Pressable>
  )
}

type TitleWeight = 'regular' | 'medium' | 'semibold'

// MiddleEllipsisText takes a style, so the title's Paper text style is spelled out for it.
function titleTextStyle(
  colors: UiColors,
  weight: TitleWeight,
  tone: 'faint' | 'danger' | 'brand' | 'foreground'
): TextStyle {
  const color = {
    faint: colors.faintForeground,
    danger: colors.dangerText,
    brand: colors.brandText,
    foreground: colors.foreground
  }[tone]
  return {
    ...textStyles.body,
    // The native weight on the page too: a style takes only hundreds (600 for Paper's 590).
    fontWeight: fontWeights[weight].native,
    color
  }
}

function WithIcon({
  icon,
  shrink = false,
  children
}: {
  icon: ReactNode
  shrink?: boolean
  children: ReactNode
}) {
  if (icon === undefined || icon === null) {
    return <>{children}</>
  }
  return (
    <View className={cn('min-w-0 flex-row items-center gap-1', shrink && 'shrink')}>
      {icon}
      {children}
    </View>
  )
}
