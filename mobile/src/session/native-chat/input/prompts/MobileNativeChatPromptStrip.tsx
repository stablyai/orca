import { useRef, useState } from 'react'
import { ChevronUp } from 'lucide-react-native'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { Pressable, View } from '../../../../ui/primitives'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatStopButton } from '../MobileNativeChatStopButton'

export type MobileNativeChatCollapsedPrompt = {
  title: string
  expand: () => void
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
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [stopHeld, setStopHeld] = useState(false)
  const stopInFlightRef = useRef(false)
  if (!prompt) {
    return null
  }
  const { stop } = prompt
  return (
    <View
      testID="native-chat-prompt-strip"
      className="flex-row items-center gap-2 border-t-[0.5px] border-separator bg-card py-1 pr-2 pl-3"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t('chat.promptStrip.expand', 'Expand')}: ${prompt.title}`}
        accessibilityState={{ expanded: false, disabled: stopHeld }}
        hitSlop={8}
        // A Stop on its way keeps the question folded, so its answers can't race it.
        disabled={stopHeld}
        className="flex-1 flex-row items-center gap-2 active:opacity-85"
        onPress={() => prompt.expand()}
      >
        <Text variant="headline" numberOfLines={1} className="flex-1">
          {prompt.title}
        </Text>
        <View className="size-7 items-center justify-center">
          <Icon icon={ChevronUp} size={16} color={colors.mutedForeground} />
        </View>
      </Pressable>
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
