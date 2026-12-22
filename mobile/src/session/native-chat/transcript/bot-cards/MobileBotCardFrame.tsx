// One anatomy for every bot setup card: a tile with the service or bot, a title, one line of why and
// a step chip; then the card's body; then one filled button and at most one quiet text action, with
// anything else behind a ⋯. A finished or dismissed card leaves a capsule instead.
import { Children, Fragment, isValidElement, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { radii, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { chatMetaType, chatRowType } from '../messages/mobile-native-chat-message-styles'
import {
  CHAT_CARD_GAP,
  CHAT_CARD_INSET,
  CHAT_CARD_SLOT,
  chatCardEdge
} from '../kit/mobile-native-chat-card-layout'
import { MobileNativeChatCapsule, MobileNativeChatCapsules } from '../kit/MobileNativeChatCapsule'
import {
  MobileNativeChatDetailsSheet,
  useMobileNativeChatDetailsSheet
} from '../kit/MobileNativeChatDetailsSheet'
import { MobileNativeChatStatusCard } from '../kit/MobileNativeChatStatusCard'

/** A logo or a bot's face inside the tile. */
export const BOT_CARD_AVATAR_SIZE = 22
/** A lucide glyph inside the tile. */
export const BOT_CARD_GLYPH_SIZE = 16

/** Whether a card's body draws anything: an empty fragment would still open a gap above the buttons. */
function drawsSomething(node: ReactNode): boolean {
  return Children.toArray(node).some((child) =>
    isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment
      ? drawsSomething(child.props.children)
      : true
  )
}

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
  const styles = useThemedStyles(stylesThemedSheet)
  const head = (
    <View style={styles.head}>
      <View style={styles.tile}>{tile}</View>
      <View style={styles.words}>
        <Text numberOfLines={titleLines} style={[styles.title, chatRowType(fontScale)]}>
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
    <View style={styles.card} testID={testID}>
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
      {drawsSomething(children) ? <View style={styles.body}>{children}</View> : null}
      {footer ? <View style={styles.column}>{footer}</View> : null}
    </View>
  )
}

/** The line of why under a card's title. */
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
    <Text numberOfLines={lines} style={[styles.why, chatMetaType(fontScale)]}>
      {children}
    </Text>
  )
}

/** A quiet line in a card's body. */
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
    <Text numberOfLines={lines} style={[styles.meta, chatMetaType(fontScale)]}>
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
  label,
  onPress,
  accessibilityLabel,
  fontScale,
  testID
}: {
  label: string
  onPress?: () => void
  accessibilityLabel?: string
  fontScale: number
  testID?: string
}): React.JSX.Element {
  return (
    <MobileNativeChatCapsules>
      <MobileNativeChatCapsule
        label={label}
        {...(onPress ? { onPress } : {})}
        {...(accessibilityLabel ? { accessibilityLabel } : {})}
        fontScale={fontScale}
        {...(testID ? { testID } : {})}
      />
    </MobileNativeChatCapsules>
  )
}

/** A card this phone can't draw: what it is, and where to finish it. The host's own line, which has
 *  the details, opens on tap. */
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
  const styles = useThemedStyles(stylesThemedSheet)
  const sheet = useMobileNativeChatDetailsSheet()
  return (
    <>
      <MobileNativeChatStatusCard
        icon={icon}
        tone="neutral"
        title={title}
        meta={meta}
        onPress={fallback ? sheet.show : undefined}
        fontScale={fontScale}
      />
      {fallback ? (
        <MobileNativeChatDetailsSheet sheet={sheet} title={title}>
          <Text selectable style={styles.fallback}>
            {fallback}
          </Text>
        </MobileNativeChatDetailsSheet>
      ) : null}
    </>
  )
}

const stylesThemedSheet = themedStyleSheet((colors) => ({
  card: { padding: CHAT_CARD_INSET, ...chatCardEdge(colors) },
  // The slot sits by a title and one line of why; more lines grow down, not around it.
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: CHAT_CARD_GAP },
  tile: {
    width: CHAT_CARD_SLOT,
    height: CHAT_CARD_SLOT,
    marginTop: spacing.xs,
    borderRadius: radii.tile,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.translucentFill
  },
  words: { flex: 1, minWidth: 0 },
  title: { color: colors.textPrimary, fontWeight: '500' },
  why: { color: colors.textSecondary },
  fallback: { ...type.body, color: colors.chatForegroundStrong },
  meta: { color: colors.textMuted },
  step: {
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    overflow: 'hidden',
    backgroundColor: colors.translucentFill,
    color: colors.textSecondary,
    fontWeight: '500'
  },
  // Everything under the head starts where the title does, so the card has one left edge.
  body: { marginTop: spacing.md, marginLeft: CHAT_CARD_SLOT + CHAT_CARD_GAP, gap: spacing.sm },
  column: { marginLeft: CHAT_CARD_SLOT + CHAT_CARD_GAP },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }
}))
