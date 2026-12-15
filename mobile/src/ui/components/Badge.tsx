import { View } from 'react-native'
import { radius, space } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { Text, type TextTone } from './Text'

const BADGE_HEIGHT = 20
const DOT_SIZE = 6
const RING_WIDTH = 2
const MAX_COUNT = 99
// Paper's 6 pt inline padding has no space token.
const PADDING_X = 6

const styles = uiStyleSheet(({ colors }) => ({
  // A row that hugs the pill, so the parent's alignItems neither stretches nor pins it.
  hug: { flexDirection: 'row', alignItems: 'flex-start', flexShrink: 0 },
  // minHeight/minWidth so Dynamic Type grows the oval instead of clipping it.
  count: {
    minHeight: BADGE_HEIGHT,
    minWidth: BADGE_HEIGHT,
    paddingHorizontal: PADDING_X,
    borderRadius: radius.full,
    backgroundColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center'
  },
  // On a 44 icon slot the oval starts at the icon's centre, 6 above its top, in a 2 pt background ring.
  // A padded wrapper, not boxShadow spread, so the ring also draws on Android before API 28.
  onIcon: {
    position: 'absolute',
    left: 22 - RING_WIDTH,
    top: space[1] - RING_WIDTH,
    padding: RING_WIDTH,
    borderRadius: radius.full,
    backgroundColor: colors.background
  },
  dotSlot: { height: BADGE_HEIGHT, justifyContent: 'center', flexShrink: 0 },
  dot: {
    width: DOT_SIZE,
    height: DOT_SIZE,
    borderRadius: radius.full,
    backgroundColor: colors.danger
  },
  label: {
    minHeight: BADGE_HEIGHT,
    paddingHorizontal: PADDING_X,
    borderRadius: radius.sm,
    flexDirection: 'row',
    alignItems: 'center'
  },
  neutral: { backgroundColor: colors.fill },
  brand: { backgroundColor: colors.brandSubtle },
  success: { backgroundColor: colors.successSubtle },
  warning: { backgroundColor: colors.warningSubtle },
  danger: { backgroundColor: colors.dangerSubtle },
  info: { backgroundColor: colors.infoSubtle }
}))

// Critical only. Over 99 shows "99+", zero shows nothing; on an icon it sits at the corner of a 44 slot.
export type BadgeProps =
  | { count: number; onIcon?: boolean }
  | { count?: undefined; onIcon?: undefined }

/** Red count oval, or a 6 pt dot when there is no count. The control it sits on owns the label. */
export function Badge({ count, onIcon = false }: BadgeProps): React.JSX.Element | null {
  const s = useUiStyles(styles)
  if (count === undefined) {
    return (
      <View style={s.dotSlot}>
        <View style={s.dot} />
      </View>
    )
  }
  if (count <= 0) {
    return null
  }
  return (
    <View style={[s.hug, onIcon ? s.onIcon : null]}>
      <View style={s.count}>
        <Text variant="caption" weight="medium" tone="brandForeground" numberOfLines={1}>
          {count > MAX_COUNT ? `${MAX_COUNT}+` : String(count)}
        </Text>
      </View>
    </View>
  )
}

export type StatusLabelTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'info'

const LABEL_TEXT_TONE: Record<StatusLabelTone, TextTone> = {
  neutral: 'mutedForeground',
  brand: 'brandText',
  success: 'successText',
  warning: 'warningText',
  danger: 'dangerText',
  info: 'infoText'
}

export type StatusLabelProps = {
  // One or two words; the label never wraps.
  label: string
  tone: StatusLabelTone
}

/** Soft status label: the tone's subtle fill with its text colour. */
export function StatusLabel({ label, tone }: StatusLabelProps): React.JSX.Element {
  const s = useUiStyles(styles)
  return (
    <View style={s.hug}>
      <View style={[s.label, s[tone]]}>
        <Text variant="caption" weight="medium" tone={LABEL_TEXT_TONE[tone]} numberOfLines={1}>
          {label}
        </Text>
      </View>
    </View>
  )
}
