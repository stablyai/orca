import { useMemo, useSyncExternalStore } from 'react'
import { Text } from 'react-native'
import {
  botGroupLimitText,
  type BotGroupLimitTurn
} from '../../../src/shared/bots/groups/bot-group-limit-line'
import { useNow } from '../hooks/use-now'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { mobileStructuredSessionStatusFeed } from '../session/native-chat/agent-session/mobile-structured-session-status-feed'
import { scaledType } from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { typography } from '../theme/mobile-theme'
import { useThemedStyles } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { groupStylesSheet } from './mobile-bot-group-styles'

/** Under an answer a usage limit ended: that it did, and when the bot goes on. */
export function MobileBotGroupLimitLine({
  client,
  sessionId,
  limit,
  fontScale
}: {
  client: RpcClient
  sessionId: string
  limit: BotGroupLimitTurn
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(groupStylesSheet)
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const now = useNow(60_000, true)
  const feed = useMemo(() => mobileStructuredSessionStatusFeed(client), [client])
  const cut = useSyncExternalStore(
    feed.subscribe,
    () => feed.getSnapshot().get(sessionId)?.usageLimitContinue
  )
  return (
    <Text style={[styles.notice, styles.turnNotice, scaledType(typography.metaSize, fontScale, 4)]}>
      {botGroupLimitText(t, limit, cut, now, locale)}
    </Text>
  )
}
