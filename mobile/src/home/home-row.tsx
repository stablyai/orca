import type { ReactNode } from 'react'
import { StyleSheet, type AccessibilityActionEvent, type AccessibilityRole } from 'react-native'
import { ChevronRightGlyph } from '../ui/glyphs'
import { Icon, type UiIcon } from '../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'
import { Text, type TextTone } from '../ui/components/Text'
import {
  isConnectionDialing,
  type ConnectionVerdict
} from '../transport/connection/connection-health'
import type { ConnectionState } from '../transport/connection/connection-state'

// Paper Pages › List: a two-line row (12 + 22 + 20 + 12 = 66), a 40 leading tile, the hairline
// inset to where the text starts (16 + 40 + 12). ListRow's anatomy, for rows that add a status
// tile, wrapping detail lines or a trailing count.

export const HOME_ROW_TEXT_INSET = 68

export type HomeDotTone = 'success' | 'warning' | 'danger' | 'faint'

const DOT_FILL: Record<HomeDotTone, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  faint: 'bg-faint-foreground'
}

const STATE_TONE: Record<ConnectionState, HomeDotTone> = {
  connected: 'success',
  connecting: 'warning',
  handshaking: 'warning',
  reconnecting: 'warning',
  disconnected: 'faint',
  'auth-failed': 'danger'
}

// The verdict's severity wins over the transport's, so the dot always matches the words beside it.
export function connectionDotTone(
  state: ConnectionState,
  verdict?: ConnectionVerdict
): HomeDotTone {
  if (verdict?.kind === 'unreachable' || verdict?.kind === 'auth-failed') {
    return 'danger'
  }
  if (verdict?.kind === 'warning' || (verdict && isConnectionDialing(verdict))) {
    return 'warning'
  }
  return STATE_TONE[state] ?? 'faint'
}

export function dotToneTextTone(tone: HomeDotTone): TextTone {
  return tone === 'faint' ? 'muted' : tone
}

/** An 8 pt connection dot, coloured by the state's severity. */
export function ConnectionDot(props: { state: ConnectionState; verdict?: ConnectionVerdict }) {
  return (
    <View
      className={cn('size-2 rounded-full', DOT_FILL[connectionDotTone(props.state, props.verdict)])}
    />
  )
}

/** A 40 tile (fill, radius md) with a 20 icon, and a status dot at its corner as Avatar draws it. */
export function HomeRowTile(props: { icon?: UiIcon; children?: ReactNode; dot?: HomeDotTone }) {
  const colors = useUiColors()
  return (
    <View className="relative size-10">
      <View className="flex-1 items-center justify-center rounded-md bg-fill">
        {props.icon ? <Icon icon={props.icon} size={20} color={colors.mutedForeground} /> : null}
        {props.children}
      </View>
      {props.dot ? (
        <View
          className={cn(
            'absolute -right-1 -bottom-1 size-3 rounded-full border-2 border-background',
            DOT_FILL[props.dot]
          )}
        />
      ) : null}
    </View>
  )
}

export type HomeRowProps = {
  leading?: ReactNode
  title: string
  titleTone?: TextTone
  subtitle?: ReactNode
  subtitleLines?: number
  /** Extra muted lines under the subtitle (what to do next). */
  details?: readonly string[]
  /** Footnote at the top right, e.g. a time. */
  meta?: string
  trailing?: ReactNode
  navigates?: boolean
  separator?: boolean
  /** Where the hairline starts when the leading slot isn't 40. */
  separatorInset?: number
  disabled?: boolean
  onPress?: () => void
  onLongPress?: () => void
  delayLongPress?: number
  accessibilityRole?: AccessibilityRole
  accessibilityLabel?: string
  accessibilityHint?: string
  accessibilityActions?: readonly { name: string; label?: string }[]
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void
  testID?: string
}

export function HomeRow(props: HomeRowProps) {
  const colors = useUiColors()
  const interactive =
    (props.onPress !== undefined || props.onLongPress !== undefined) && !props.disabled
  return (
    <Pressable
      accessibilityRole={props.accessibilityRole ?? 'button'}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={{ disabled: props.disabled }}
      accessibilityActions={props.accessibilityActions}
      onAccessibilityAction={props.onAccessibilityAction}
      onPress={props.onPress}
      onLongPress={props.onLongPress}
      delayLongPress={props.delayLongPress}
      disabled={props.disabled || !interactive}
      testID={props.testID}
    >
      {({ pressed }) => (
        <MotionSurface
          className="min-h-11 flex-row items-start gap-3 px-4 py-3"
          style={pressFillStyle(pressed && interactive, colors.fillPressed)}
        >
          {props.leading ? <View className="self-start">{props.leading}</View> : null}
          <View className="min-w-0 flex-1">
            <Text
              variant="headline"
              tone={props.disabled ? 'faint' : (props.titleTone ?? 'foreground')}
              numberOfLines={1}
            >
              {props.title}
            </Text>
            {props.subtitle !== undefined && props.subtitle !== null ? (
              <Text
                variant="subhead"
                tone={props.disabled ? 'faint' : 'muted'}
                numberOfLines={props.subtitleLines ?? 1}
              >
                {props.subtitle}
              </Text>
            ) : null}
            {props.details?.map((line) => (
              <Text key={line} variant="subhead" tone="muted" numberOfLines={3}>
                {line}
              </Text>
            ))}
          </View>
          {props.meta !== undefined ? (
            <Text variant="footnote" tone="muted" numberOfLines={1} className="pt-0.5">
              {props.meta}
            </Text>
          ) : null}
          {props.trailing || props.navigates ? (
            <View className="flex-row items-center gap-3 self-center">
              {props.trailing}
              {props.navigates ? (
                <Icon icon={ChevronRightGlyph} size={20} color={colors.faintForeground} />
              ) : null}
            </View>
          ) : null}
          {props.separator ? <HomeRowSeparator inset={props.separatorInset} /> : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}

/** The row hairline, inset to where a 40-leading row's text starts. */
export function HomeRowSeparator({ inset = HOME_ROW_TEXT_INSET }: { inset?: number }) {
  return (
    <View
      pointerEvents="none"
      className="absolute right-0 bottom-0 bg-separator"
      style={{ left: inset, height: StyleSheet.hairlineWidth }}
    />
  )
}
