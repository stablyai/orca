import { useRouter } from 'expo-router'
import { Bot, ChevronRight } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import type { CloudEnrollment } from '../cloud/cloud-device-identity'
import { cloudHomeRowStylesSheet } from '../home/cloud-home-row-styles'
import { homeListStylesSheet } from '../home/home-list-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useCloudBotRuns, useCloudBots } from './use-cloud-bots'

/**
 * Home's way into cloud bots, inside the Cloud section. It shows only when the control plane answers
 * with at least one bot this person may use: with cloud bots off (the gateway answers 404) or no
 * grants, Home looks exactly as before.
 */
export function CloudBotsHomeRow(props: { enrollment: CloudEnrollment | null | undefined }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(homeListStylesSheet)
  const tiles = useThemedStyles(cloudHomeRowStylesSheet)
  const router = useRouter()
  const bots = useCloudBots(props.enrollment)
  const count = bots.data?.length ?? 0
  const waiting = useCloudBotRuns(props.enrollment, { needsMe: true }, { enabled: count > 0 })
  if (count === 0) {
    return null
  }
  const needsYou = (waiting.data ?? []).length > 0
  return (
    <>
      <Pressable
        accessibilityRole="button"
        testID="cloud-bots-home-row"
        style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
        onPress={() => router.push('/cloud-bots')}
      >
        <View style={tiles.tile}>
          <Bot size={17} strokeWidth={1.8} color={colors.textPrimary} />
        </View>
        <View style={styles.text}>
          <Text style={styles.title}>{t('cloudBots.home.title', 'Cloud bots')}</Text>
          <Text style={[styles.subtitle, needsYou ? { color: colors.statusAmber } : null]}>
            {needsYou
              ? t('cloudBots.home.needsYou', 'A run needs you')
              : t('cloudBots.home.subtitle', 'Ask, follow up and check runs')}
          </Text>
        </View>
        <View style={styles.trailing}>
          <ChevronRight size={18} color={colors.textMuted} />
        </View>
      </Pressable>
      <View style={tiles.tileSeparator} />
    </>
  )
}
