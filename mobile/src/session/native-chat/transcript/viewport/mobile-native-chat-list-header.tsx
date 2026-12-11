import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { ActivityIndicator, Animated, Easing, Platform, Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { stylesSheet } from '../../mobile-native-chat-view-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import type { OlderPagePhase } from '../ingestion/use-mobile-older-page-loader'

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
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return (
    <ActivityIndicator
      size="small"
      color={colors.textMuted}
      accessibilityLabel={t('chat.listHeader.loadingEarlier', 'Loading earlier messages')}
    />
  )
}

function EarlierUnavailableNotice({
  styles
}: {
  styles: ReturnType<typeof stylesSheet.resolve>
}): ReactElement {
  const t = useMobileTranslation()
  return (
    <View style={styles.loadEarlier}>
      <FadeIn delay={0}>
        <Text style={styles.loadEarlierFailedText}>
          {t('chat.listHeader.earlierUnavailable', "Earlier messages can't be loaded.")}
        </Text>
      </FadeIn>
    </View>
  )
}

function LoadEarlierFailedNotice({
  loadEarlier,
  styles
}: {
  loadEarlier: () => void
  styles: ReturnType<typeof stylesSheet.resolve>
}): ReactElement {
  const t = useMobileTranslation()
  return (
    <View style={styles.loadEarlier}>
      <FadeIn delay={0}>
        <View style={styles.loadEarlierFailed}>
          <Text style={styles.loadEarlierFailedText} numberOfLines={1}>
            {t('chat.listHeader.loadEarlierFailed', "Couldn't load earlier messages")}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={loadEarlier}
            style={({ pressed }) => [styles.retryPill, pressed && styles.retryPillPressed]}
          >
            <Text style={styles.retryPillLabel}>{t('chat.listHeader.tryAgain', 'Try Again')}</Text>
          </Pressable>
        </View>
      </FadeIn>
    </View>
  )
}

// Delay fast-page spinners and require explicit retry after failure; near-top scrolling must not loop retries.
export function mobileNativeChatListHeader(
  hasMore: boolean | undefined,
  olderPages: OlderPagePhase | undefined,
  loadEarlier: () => void,
  styles: ReturnType<typeof stylesSheet.resolve>
): ReactElement | null {
  if (olderPages === 'unavailable') {
    return <EarlierUnavailableNotice styles={styles} />
  }
  if (!hasMore) {
    return null
  }
  if (olderPages === 'failed') {
    return <LoadEarlierFailedNotice loadEarlier={loadEarlier} styles={styles} />
  }
  return (
    <View style={styles.loadEarlier}>
      <FadeIn key="loading" delay={SPINNER_DELAY_MS}>
        <LoadingEarlierSpinner />
      </FadeIn>
    </View>
  )
}
