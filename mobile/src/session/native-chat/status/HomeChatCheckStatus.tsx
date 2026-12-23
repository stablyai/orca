import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useHomeChatCheck } from '../home-chat-confirmation-store'
import { stylesSheet } from '../mobile-native-chat-view-styles'

// A usual check ends sooner, and its line would only flash.
const CHECKING_LINE_DELAY_MS = 800

/** Why Send is off while a bot's Home Chat is unconfirmed, and the way to try again. */
export function HomeChatCheckStatus({
  sessionId
}: {
  sessionId: string | null
}): React.JSX.Element | null {
  const check = useHomeChatCheck(sessionId)
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [slow, setSlow] = useState(false)
  const checking = check?.status === 'checking'
  useEffect(() => {
    if (!checking) {
      return
    }
    const timer = setTimeout(() => setSlow(true), CHECKING_LINE_DELAY_MS)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [checking])
  if (!check || (checking && !slow)) {
    return null
  }
  return (
    <View style={styles.inputLockStatusRow}>
      <Text style={styles.inputLockStatus} accessibilityLiveRegion="polite">
        {check.status === 'checking'
          ? t('chat.rewind.unavailable', 'Wait for the chat to finish connecting.')
          : (check.reason ??
            t(
              'session.writeNotice.mailOwnerUnconfirmed',
              "Orca couldn't confirm this message is still meant for this chat."
            ))}
      </Text>
      {check.status === 'failed' ? (
        <Pressable
          accessibilityRole="button"
          onPress={check.retry}
          style={({ pressed }) => [styles.retryPill, pressed && styles.retryPillPressed]}
        >
          <Text style={styles.retryPillLabel}>{t('common.retry', 'Retry')}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}
