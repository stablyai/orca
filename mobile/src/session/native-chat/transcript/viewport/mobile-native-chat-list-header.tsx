import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Pressable,
  Text,
  View,
  type TextProps
} from 'react-native'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useNativeChatFontScale } from '../../preferences/native-chat-text-settings'
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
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

function HeaderText({ style, ...props }: TextProps): ReactElement {
  return <Text {...props} style={[style, chatMetaType(useNativeChatFontScale())]} />
}

function LoadingEarlierSpinner({ label }: { label: string }): ReactElement {
  const colors = useMobileColors()
  return <ActivityIndicator size="small" color={colors.textMuted} accessibilityLabel={label} />
}

// Delay fast-page spinners and require explicit retry after failure; near-top scrolling must not loop retries.
export function mobileNativeChatListHeader(
  hasMore: boolean | undefined,
  olderPages: OlderPagePhase | undefined,
  loadEarlier: () => void,
  styles: ReturnType<typeof stylesSheet.resolve>,
  t: Translate
): ReactElement | null {
  if (olderPages === 'unavailable') {
    return (
      <View style={styles.loadEarlier}>
        <FadeIn delay={0}>
          <HeaderText style={styles.loadEarlierFailedText}>
            {t('chat.listHeader.earlierUnavailable', "Earlier messages can't be loaded.")}
          </HeaderText>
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
          <View style={styles.loadEarlierFailed}>
            <HeaderText style={styles.loadEarlierFailedText} numberOfLines={1}>
              {t('chat.listHeader.loadEarlierFailed', "Couldn't load earlier messages")}
            </HeaderText>
            <Pressable
              accessibilityRole="button"
              onPress={loadEarlier}
              style={({ pressed }) => [styles.retryPill, pressed && styles.retryPillPressed]}
            >
              <HeaderText style={styles.retryPillLabel}>
                {t('chat.listHeader.tryAgain', 'Try Again')}
              </HeaderText>
            </Pressable>
          </View>
        </FadeIn>
      </View>
    )
  }
  return (
    <View style={styles.loadEarlier}>
      <FadeIn key="loading" delay={SPINNER_DELAY_MS}>
        <LoadingEarlierSpinner
          label={t('chat.listHeader.loadingEarlier', 'Loading earlier messages')}
        />
      </FadeIn>
    </View>
  )
}
