import { useEffect, useMemo, useRef, useState } from 'react'
import {
  I18nManager,
  Platform,
  Pressable,
  ScrollView,
  Text,
  type ScrollViewInstance
} from 'react-native'
import { Check } from 'lucide-react-native'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'
import {
  resolveTabStripItemSpan,
  resolveTabStripScrollOffset
} from '../../../../components/controls/tab-strip-scroll'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  ASK_CARD_PADDING,
  mobileNativeChatAskStylesSheet as stylesSheet
} from './MobileNativeChatAsk.styles'

type Props = {
  questions: AskPrompt['questions']
  questionKeys: readonly string[] | undefined
  activeIndex: number
  isAnswered: (qi: number) => boolean
  disabled: boolean
  inScroll: boolean
  onSelect: (index: number) => void
}

export function MobileNativeChatAskTabs({
  questions,
  questionKeys,
  activeIndex,
  isAnswered,
  disabled,
  inScroll,
  onSelect
}: Props): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const scrollRef = useRef<ScrollViewInstance>(null)
  const scrollX = useRef<number | null>(null)
  const lastRevealedTrigger = useRef<string | null>(null)
  const [viewportWidth, setViewportWidth] = useState(0)
  // State so per-tab layout arrivals re-run the reveal effect.
  const [widths, setWidths] = useState<Readonly<Record<string, number>>>({})

  const tabKeys = useMemo(
    () => questions.map((_, i) => questionKeys?.[i] ?? String(i)),
    [questions, questionKeys]
  )
  const activeKey = tabKeys[activeIndex]
  const revealTrigger = `${activeIndex}\0${tabKeys.join('\n')}\0${viewportWidth}`

  useEffect(() => {
    if (lastRevealedTrigger.current === revealTrigger) {
      return
    }
    if (!scrollRef.current || viewportWidth <= 0) {
      return
    }
    const rtl = Platform.OS !== 'web' && I18nManager.isRTL
    const span = resolveTabStripItemSpan({
      keys: tabKeys,
      widths,
      activeKey,
      paddingHorizontal: ASK_CARD_PADDING,
      gap: spacing.xs,
      rtl
    })
    if (!span) {
      return
    }
    const currentOffset =
      scrollX.current ?? (rtl ? Math.max(0, span.contentWidth - viewportWidth) : 0)
    const x = resolveTabStripScrollOffset({
      ...span,
      viewportWidth,
      currentOffset,
      margin: ASK_CARD_PADDING,
      rtl
    })
    scrollX.current = x
    scrollRef.current.scrollTo({ x, animated: false })
    lastRevealedTrigger.current = revealTrigger
  }, [activeKey, revealTrigger, tabKeys, viewportWidth, widths])

  return (
    <ScrollView
      ref={scrollRef}
      horizontal
      alwaysBounceHorizontal={false}
      showsHorizontalScrollIndicator={false}
      style={[styles.tabs, inScroll && styles.tabsInScroll]}
      contentContainerStyle={styles.tabsContent}
      keyboardShouldPersistTaps="always"
      accessibilityRole="tablist"
      onLayout={(event) => {
        const width = event.nativeEvent.layout.width
        if (width > 0 && Number.isFinite(width)) {
          setViewportWidth((current) => (current === width ? current : width))
        }
      }}
      onScroll={(event) => {
        scrollX.current = event.nativeEvent.contentOffset.x
      }}
      scrollEventThrottle={16}
    >
      {questions.map((qq, i) => {
        const tabKey = tabKeys[i]!
        return (
          <Pressable
            key={tabKey}
            onLayout={(event) => {
              // Widths, not x: web reports only size changes, so a shifted tab's x goes stale.
              const width = event.nativeEvent.layout.width
              setWidths((known) =>
                width <= 0 || !Number.isFinite(width) || known[tabKey] === width
                  ? known
                  : { ...known, [tabKey]: width }
              )
            }}
            style={({ pressed }) => [
              styles.tab,
              i === activeIndex && styles.tabActive,
              pressed && pressedStyle
            ]}
            disabled={disabled}
            accessibilityRole="tab"
            aria-selected={i === activeIndex}
            onPress={() => onSelect(i)}
          >
            <Text
              style={[styles.tabText, i === activeIndex && styles.tabTextActive]}
              numberOfLines={1}
            >
              {qq.header || t('chat.ask.step', 'Step {{step}}', { step: i + 1 })}
            </Text>
            {isAnswered(i) ? <Check size={11} color={colors.statusGreen} strokeWidth={3} /> : null}
          </Pressable>
        )
      })}
    </ScrollView>
  )
}
