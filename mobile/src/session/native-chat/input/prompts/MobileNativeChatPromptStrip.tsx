import { useMemo, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ChevronUp, X } from 'lucide-react-native'
import { triggerSelection } from '../../../../platform/haptics/haptics'
import { spacing, typography, pressedStyle } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatStopButton } from '../MobileNativeChatStopButton'
import { splitAskingSentence } from './mobile-ask-sentence'

export type MobileNativeChatCollapsedPrompt = {
  title: string
  expand: () => void
  /** An agent's question: the strip shows its sentence that asks. */
  question?: true
  /** Skips an async question for good, which folding only puts away. */
  discard?: () => void
  /** The agent waits on this answer alone, so collapsing it gives no composer back. */
  holdsInput?: true
  /** Stops the turn while the card is folded; the composer's Stop is away with the composer. */
  stop?: () => Promise<boolean>
}

/** A collapsed prompt's one line, above the queue; nothing while no prompt is collapsed. */
export function MobileNativeChatPromptStrip({
  prompt
}: {
  prompt?: MobileNativeChatCollapsedPrompt | null
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [stopHeld, setStopHeld] = useState(false)
  const stopInFlightRef = useRef(false)
  const asked = prompt?.question ? prompt.title : null
  const ask = useMemo(() => (asked ? splitAskingSentence(asked)?.ask : null), [asked])
  if (!prompt) {
    return null
  }
  const { stop, discard } = prompt
  const title = ask ?? prompt.title
  return (
    <View testID="native-chat-prompt-strip" style={styles.strip}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t('chat.promptStrip.expand', 'Expand')}: ${title}`}
        accessibilityState={{ expanded: false, disabled: stopHeld }}
        aria-expanded={false}
        hitSlop={8}
        // A Stop on its way keeps the question folded, so its answers can't race it.
        disabled={stopHeld}
        style={({ pressed }) => [styles.expandRow, pressed && pressedStyle]}
        onPress={() => prompt.expand()}
      >
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        <View style={styles.action}>
          <ChevronUp size={16} color={colors.textMuted} />
        </View>
      </Pressable>
      {discard ? (
        <Pressable
          testID="prompt-strip-discard"
          accessibilityRole="button"
          accessibilityLabel={t('bots.items.activity.discard', 'Discard')}
          style={({ pressed }) => [styles.discard, pressed && pressedStyle]}
          onPress={() => {
            triggerSelection()
            discard()
          }}
        >
          <X size={16} color={colors.textMuted} />
        </Pressable>
      ) : null}
      {stop ? (
        <MobileNativeChatStopButton
          held={stopHeld}
          onStop={() => {
            if (stopInFlightRef.current || stopHeld) {
              return
            }
            stopInFlightRef.current = true
            setStopHeld(true)
            void (async () => {
              try {
                await stop()
              } catch {
                // Stop callers surface their own failure notice; guard against unexpected rejections.
              } finally {
                stopInFlightRef.current = false
                setStopHeld(false)
              }
            })()
          }}
        />
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  action: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  // As tall as the strip, and clear of the expand row's hitSlop.
  discard: {
    marginLeft: spacing.sm,
    width: 44,
    height: 44,
    marginVertical: -spacing.xs,
    alignItems: 'center',
    justifyContent: 'center'
  },
  expandRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.md,
    paddingRight: spacing.sm,
    paddingVertical: spacing.xs,
    backgroundColor: colors.chatPanel,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle
  },
  title: { flex: 1, color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' }
}))
