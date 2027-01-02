// One request in Needs you: what it is about in grey, what it asks as the lead, then its answers. Every
// request shares one text edge, and what is answered here shows its whole lead.
import type { ReactNode, RefObject } from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { feedback, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** For text of any length that a tap opens in full. */
export const OPENED_LEAD_LINES = 4

export function MobileBotNeedsYouCard({
  owner,
  context,
  lead,
  leadLines,
  leading,
  trailing,
  media,
  links,
  unreachable = false,
  disabled,
  checked,
  accessibilityLabel,
  anchorRef,
  onPress,
  onLongPress,
  children
}: {
  /** In a group's list: the member it is from. */
  owner?: ReactNode
  /** What it is about: the item's or chat's title. */
  context?: string
  /** What it asks; absent when the answers' own context says it, as a command does. */
  lead?: string
  /** The most lines the lead takes, for text a tap opens in full. */
  leadLines?: number
  /** The check while selecting. */
  leading?: ReactNode
  /** Its age, on the first line. */
  trailing?: ReactNode
  media?: ReactNode
  /** Tappable separately from the head, even when the card has no inline answers. */
  links?: ReactNode
  /** The phone can't open it where it runs. */
  unreachable?: boolean
  disabled: boolean
  /** Selecting: whether it is checked; null otherwise. */
  checked?: boolean | null
  accessibilityLabel: string
  /** What a long-press menu hangs from: the head, since a card tall with answers leaves no room. */
  anchorRef?: RefObject<HostInstance | null>
  onPress: (() => void) | undefined
  onLongPress?: () => void
  /** Its answers; without any, a chevron says a tap opens it. */
  children?: ReactNode
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const selecting = checked !== undefined && checked !== null
  const answers = children !== undefined && children !== null
  const opens = Boolean(onPress) || selecting || unreachable
  const text = (
    <>
      {leading ? <View style={styles.leading}>{leading}</View> : null}
      <View style={styles.text}>
        <View style={styles.line}>
          <View style={styles.about}>
            {owner}
            {context ? <Text style={styles.context}>{context}</Text> : null}
          </View>
          {trailing}
        </View>
        {lead || media ? (
          <View style={styles.line}>
            <Text style={styles.lead} numberOfLines={leadLines}>
              {lead}
            </Text>
            {media}
            {!answers && !selecting && !unreachable ? (
              <ChevronRight size={16} color={colors.textMuted} style={styles.chevron} />
            ) : null}
          </View>
        ) : null}
      </View>
    </>
  )
  if (!opens) {
    return (
      <View style={disabled && styles.dimmed}>
        <View style={[styles.head, !lead && answers && styles.headOverContext]}>{text}</View>
        {children}
      </View>
    )
  }
  return (
    <View style={(unreachable || disabled) && styles.dimmed}>
      <Pressable
        ref={anchorRef}
        onPress={onPress}
        onLongPress={
          onLongPress
            ? () => {
                triggerMediumImpact()
                onLongPress()
              }
            : undefined
        }
        delayLongPress={onLongPress ? 400 : undefined}
        disabled={disabled || unreachable || !onPress}
        accessibilityRole={selecting ? 'checkbox' : 'button'}
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{
          disabled: disabled || unreachable || !onPress,
          ...(selecting ? { checked } : {})
        }}
        aria-checked={selecting ? checked : undefined}
        style={({ pressed }) => [
          styles.head,
          !lead && answers && styles.headOverContext,
          pressed && styles.pressed
        ]}
      >
        {text}
      </Pressable>
      {links}
      {children}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  dimmed: { opacity: feedback.disabledOpacity },
  head: {
    flexDirection: 'row',
    gap: spacing.md,
    minHeight: 48,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.md
  },
  // The answers' own context follows at once; 44 pt keeps the title tappable.
  headOverContext: { minHeight: 44, paddingBottom: 0 },
  pressed: { backgroundColor: colors.translucentFill },
  leading: { height: type.chatRow.lineHeight, justifyContent: 'center' },
  text: { flex: 1, minWidth: 0, gap: spacing.xsm },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  about: { flex: 1, minWidth: 0, gap: spacing.xxs },
  context: { ...type.chatRow, color: colors.textSecondary },
  lead: { ...type.chatHeading3, flex: 1, minWidth: 0, color: colors.textPrimary },
  chevron: { marginTop: (type.chatHeading3.lineHeight - 16) / 2 }
}))
