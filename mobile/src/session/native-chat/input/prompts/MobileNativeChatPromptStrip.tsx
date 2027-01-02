import { useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ChevronUp } from 'lucide-react-native'
import { spacing, typography, pressedStyle } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatStopButton } from '../MobileNativeChatStopButton'
import { heldSendControl, holdSend, useHeldSend } from '../../../../components/controls/held-sends'

export type MobileNativeChatCollapsedPrompt = {
  title: string
  expand: () => void
  /** The agent waits on this answer alone, so collapsing it gives no composer back. */
  holdsInput?: true
  /** Stops the turn while the card is folded; the composer's Stop is away with the composer. */
  stop?: () => Promise<boolean>
  /** The prompt occurrence, so a Stop on its way locks this strip wherever it is drawn. */
  holdKey?: string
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
  const [stopLocal, setStopHeld] = useState(false)
  const stopInFlightRef = useRef(false)
  const stopElsewhere = useHeldSend(prompt?.holdKey) !== null
  if (!prompt) {
    return null
  }
  const { stop, holdKey } = prompt
  const stopHeld = stopLocal || stopElsewhere
  return (
    <View testID="native-chat-prompt-strip" style={styles.strip}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t('chat.promptStrip.expand', 'Expand')}: ${prompt.title}`}
        accessibilityState={{ expanded: false, disabled: stopHeld }}
        aria-expanded={false}
        hitSlop={8}
        // A Stop on its way keeps the question folded, so its answers can't race it.
        disabled={stopHeld}
        style={({ pressed }) => [styles.expandRow, pressed && pressedStyle]}
        onPress={() => prompt.expand()}
      >
        <Text style={styles.title} numberOfLines={1}>
          {prompt.title}
        </Text>
        <View style={styles.action}>
          <ChevronUp size={16} color={colors.textMuted} />
        </View>
      </Pressable>
      {stop ? (
        <MobileNativeChatStopButton
          held={stopHeld}
          onStop={() => {
            if (stopInFlightRef.current || stopHeld || heldSendControl(holdKey) !== null) {
              return
            }
            stopInFlightRef.current = true
            setStopHeld(true)
            if (holdKey !== undefined) {
              holdSend(holdKey, 'stop')
            }
            void (async () => {
              try {
                await stop()
              } catch {
                // Stop callers surface their own failure notice; guard against unexpected rejections.
              } finally {
                if (holdKey !== undefined) {
                  holdSend(holdKey, null)
                }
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
