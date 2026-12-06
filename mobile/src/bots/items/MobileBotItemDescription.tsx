import { useState } from 'react'
import { MobileNativeChatMarkdown } from '../../session/native-chat/transcript/message-content/MobileNativeChatMarkdown'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../platform/text-selection/inline-text-selection'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Text } from '../../ui/components/Text'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressScaleStyle } from '../../ui/press'

const DESCRIPTION_LINES_HEIGHT = 3 * 20

/** The description's first three lines, then Show more; Markdown, as the desktop draws it, in the
 *  secondary text color so the title leads. */
export function MobileBotItemDescription({ text }: { text: string }) {
  const t = useMobileTranslation()
  const reduceMotion = useReduceMotion()
  const [open, setOpen] = useState(false)
  const [height, setHeight] = useState(0)
  const clamps = height > DESCRIPTION_LINES_HEIGHT + 4
  return (
    // The disclosure row's height is the space under the text; without it, the header's own bottom pad.
    <View className={cn('mt-1', !clamps && 'pb-2')}>
      <View className={!open && clamps ? 'max-h-15 overflow-hidden' : undefined}>
        <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
          <MobileNativeChatMarkdown
            content={text}
            rangeSelectable={INLINE_TEXT_SELECTION}
            tone="quiet"
          />
        </View>
      </View>
      {clamps ? (
        // The row itself is the 44 pt tap target: hitSlop works on native only, and this page also
        // renders on the web.
        <Pressable
          onPress={() => setOpen(!open)}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          aria-expanded={open}
          className="min-h-11 items-start justify-center"
        >
          {({ pressed }) => (
            <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
              <Text variant="footnote" weight="semibold" tone="muted">
                {open
                  ? t('bots.items.view.showLess', 'Show less')
                  : t('bots.items.view.showMore', 'Show more')}
              </Text>
            </MotionSurface>
          )}
        </Pressable>
      ) : null}
    </View>
  )
}
