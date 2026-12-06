import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { ActivityIndicator, Animated, Easing, Platform, View } from 'react-native'
import type { stylesSheet } from '../../mobile-native-chat-view-styles'
import { View as ClassView } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Button } from '../../../../ui/components/Button'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import type { OlderPagePhase } from '../ingestion/use-mobile-older-page-loader'

const LOAD_EARLIER_FAILED = "Couldn't load earlier messages"
const LOAD_EARLIER_RETRY = 'Try Again'
const EARLIER_UNAVAILABLE = "Earlier messages can't be loaded."
const LOADING_EARLIER = 'Loading earlier messages'
/** A page that lands this fast never shows its spinner. */
const SPINNER_DELAY_MS = 200
const FADE_MS = 180

function FadeIn({ delay, children }: { delay: number; children: ReactNode }): ReactElement {
  const [opacity] = useState(() => new Animated.Value(0))
  useEffect(() => {
    const fade = Animated.timing(opacity, {
      toValue: 1,
      duration: FADE_MS,
      delay,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web'
    })
    fade.start()
    return () => fade.stop()
  }, [opacity, delay])
  return <Animated.View style={{ opacity }}>{children}</Animated.View>
}

function LoadingEarlierSpinner(): ReactElement {
  const colors = useUiColors()
  return (
    <ActivityIndicator
      size="small"
      color={colors.mutedForeground}
      accessibilityLabel={LOADING_EARLIER}
    />
  )
}

// `styles` is the chat view's sheet: its loadEarlier box holds the list's measured header height.
// Delay fast-page spinners and require explicit retry after failure; near-top scrolling must not loop retries.
export function mobileNativeChatListHeader(
  hasMore: boolean | undefined,
  olderPages: OlderPagePhase | undefined,
  loadEarlier: () => void,
  styles: ReturnType<typeof stylesSheet.resolve>
): ReactElement | null {
  if (olderPages === 'unavailable') {
    return (
      <View style={styles.loadEarlier}>
        <FadeIn delay={0}>
          <Text variant="footnote" tone="muted" className="shrink text-center">
            {EARLIER_UNAVAILABLE}
          </Text>
        </FadeIn>
      </View>
    )
  }
  if (!hasMore) {
    return null
  }
  if (olderPages === 'failed') {
    return (
      <View style={styles.loadEarlier}>
        <FadeIn delay={0}>
          <ClassView className="flex-row items-center gap-2 px-3">
            <Text variant="footnote" tone="muted" className="shrink text-center" numberOfLines={1}>
              {LOAD_EARLIER_FAILED}
            </Text>
            <Button
              size="sm"
              variant="secondary"
              label={LOAD_EARLIER_RETRY}
              onPress={loadEarlier}
            />
          </ClassView>
        </FadeIn>
      </View>
    )
  }
  return (
    <View style={styles.loadEarlier}>
      <FadeIn key="loading" delay={SPINNER_DELAY_MS}>
        <LoadingEarlierSpinner />
      </FadeIn>
    </View>
  )
}
