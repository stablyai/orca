// One anatomy for every bot setup card: a tile with the service or bot, a title, one line of why and
// a step chip; then the card's body; then one filled button and at most one quiet text action, with
// anything else behind a ⋯. A finished or dismissed card leaves a capsule instead.
import { Children, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { radii, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { stylesSheet } from '../agent-messages/mobile-agent-message-card-styles'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatCapsule, MobileNativeChatCapsules } from '../kit/MobileNativeChatCapsule'
import { MobileNativeChatStatusCard } from '../kit/MobileNativeChatStatusCard'

export const BOT_CARD_TILE_SIZE = 32
/** A logo or a bot's face inside the tile. */
export const BOT_CARD_AVATAR_SIZE = 22
/** A lucide glyph inside the tile. */
export const BOT_CARD_GLYPH_SIZE = 16

export function MobileBotCardFrame({
  tile,
  title,
  titleLines = 2,
  why,
  step,
  accessory,
  footer,
  fontScale,
  onToggle,
  expanded,
  testID,
  children
}: {
  tile: ReactNode
  title: string
  titleLines?: number
  /** One line of why under the title: a string, or the card's own meta line. */
  why?: ReactNode
  /** "3 of 4", in a chip on the right. */
  step?: string | null
  /** On the right when there's no step, e.g. the fold's chevron. */
  accessory?: ReactNode
  footer?: ReactNode
  fontScale: number
  /** Folds the card's details open from the header. */
  onToggle?: () => void
  expanded?: boolean
  testID?: string
  children?: ReactNode
}): React.JSX.Element {
  const card = useThemedStyles(stylesSheet)
  const styles = useThemedStyles(stylesThemedSheet)
  const head = (
    <View style={styles.head}>
      <View style={styles.tile}>{tile}</View>
      <View style={styles.words}>
        <Text numberOfLines={titleLines} style={[styles.title, scaledType(16, fontScale, 5)]}>
          {title}
        </Text>
        {typeof why === 'string' ? (
          <MobileBotCardWhy fontScale={fontScale}>{why}</MobileBotCardWhy>
        ) : (
          why
        )}
      </View>
      {step ? (
        <Text style={[styles.step, { fontSize: 12 * fontScale, lineHeight: 18 * fontScale }]}>
          {step}
        </Text>
      ) : (
        accessory
      )}
    </View>
  )
  return (
    <View style={[card.compactCard, styles.card]} testID={testID}>
      {onToggle ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: expanded === true }}
          onPress={onToggle}
        >
          {head}
        </Pressable>
      ) : (
        head
      )}
      {Children.toArray(children).length > 0 ? <View style={styles.body}>{children}</View> : null}
      {footer}
    </View>
  )
}

/** The line of why under a card's title, 13 pt. */
export function MobileBotCardWhy({
  children,
  fontScale,
  lines = 2
}: {
  children: ReactNode
  fontScale: number
  lines?: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesThemedSheet)
  return (
    <Text numberOfLines={lines} style={[styles.why, scaledType(13, fontScale, 5)]}>
      {children}
    </Text>
  )
}

/** A quiet line in a card's body, 12 pt. */
export function MobileBotCardMeta({
  children,
  fontScale,
  lines = 1
}: {
  children: ReactNode
  fontScale: number
  lines?: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesThemedSheet)
  return (
    <Text
      numberOfLines={lines}
      style={[styles.meta, scaledType(typography.metaSize, fontScale, 4)]}
    >
      {children}
    </Text>
  )
}

/** A left-aligned row of pills, for a card outside the setup anatomy (a tool the bot added). */
export function MobileBotCardActions({ children }: { children: ReactNode }): React.JSX.Element {
  const styles = useThemedStyles(stylesThemedSheet)
  return <View style={styles.actions}>{children}</View>
}

/** What a finished or dismissed card leaves: a centred capsule. Tapping it reopens the choice. */
export function MobileBotCardCapsule({
  icon,
  label,
  onPress,
  accessibilityLabel,
  fontScale,
  testID
}: {
  icon: LucideIcon
  label: string
  onPress?: () => void
  accessibilityLabel?: string
  fontScale: number
  testID?: string
}): React.JSX.Element {
  return (
    <MobileNativeChatCapsules>
      <MobileNativeChatCapsule
        icon={icon}
        label={label}
        {...(onPress ? { onPress } : {})}
        {...(accessibilityLabel ? { accessibilityLabel } : {})}
        fontScale={fontScale}
        {...(testID ? { testID } : {})}
      />
    </MobileNativeChatCapsules>
  )
}

/** A card this phone can't draw: what it is, and where to finish it. The host's own line is read
 *  out with it. */
export function MobileBotCardFallback({
  icon,
  title,
  meta,
  fallback,
  fontScale
}: {
  icon: LucideIcon
  title: string
  meta: string
  fallback?: string
  fontScale: number
}): React.JSX.Element {
  return (
    <View accessible accessibilityLabel={[title, meta, fallback].filter(Boolean).join(', ')}>
      <MobileNativeChatStatusCard
        icon={icon}
        tone="neutral"
        title={title}
        meta={meta}
        fontScale={fontScale}
      />
    </View>
  )
}

const stylesThemedSheet = themedStyleSheet((colors) => ({
  card: { padding: 14 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  tile: {
    width: BOT_CARD_TILE_SIZE,
    height: BOT_CARD_TILE_SIZE,
    borderRadius: radii.tile,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.translucentFill
  },
  words: { flex: 1, minWidth: 0 },
  title: { color: colors.textPrimary, fontWeight: '600' },
  why: { color: colors.textSecondary },
  meta: { color: colors.textMuted },
  step: {
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    overflow: 'hidden',
    backgroundColor: colors.translucentFill,
    color: colors.textSecondary,
    fontWeight: '600'
  },
  body: { marginTop: spacing.md, gap: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }
}))
