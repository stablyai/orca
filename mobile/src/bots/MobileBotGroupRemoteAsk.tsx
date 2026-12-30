// A bot on a paired computer, asked by mail: its answer when it arrives, else one quiet line saying where
// the question stands, in the desktop's words. No live work, tools or approvals show; they stay on that computer.
import { useMemo, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import type { BotGroupRemoteAsk } from '../../../src/shared/bots/groups/bot-group'
import { botGroupRemoteAskLines } from '../../../src/shared/bots/groups/bot-group-remote-ask-lines'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileNativeChatBotIdentityContext } from '../session/native-chat/mobile-native-chat-bot-identity'
import { MobileNativeChatRowOverlaysHost } from '../session/native-chat/transcript/message-actions/MobileNativeChatRowOverlaysHost'
import { MobileNativeChatMessage } from '../session/native-chat/transcript/messages/MobileNativeChatMessage'
import { MobileNativeChatTurnStatus } from '../session/native-chat/transcript/messages/MobileNativeChatTurnStatus'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import { MobileBotAvatar } from './avatars/MobileBotAvatar'
import {
  MobileNativeChatEventName,
  MobileNativeChatEventRow
} from '../session/native-chat/transcript/messages/MobileNativeChatEventRow'
import {
  scaledType,
  stylesSheet,
  TRANSCRIPT_GLYPH_SLOT
} from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { typography } from '../theme/mobile-theme'
import { groupStylesSheet } from './mobile-bot-group-styles'
import { useThemedStyles } from '../theme/themed-styles'

export function MobileBotGroupRemoteAsk({
  ask,
  fontScale,
  children
}: {
  ask: BotGroupRemoteAsk
  fontScale: number
  /** What it replies to, over its name. */
  children?: ReactNode
}) {
  const messageStyles = useThemedStyles(stylesSheet)
  const styles = useThemedStyles(groupStylesSheet)
  const t = useMobileTranslation()
  const { answer, status, detail, shortened } = botGroupRemoteAskLines(ask, t)
  const metaScale = scaledType(typography.metaSize, fontScale, 4)
  const conversation = useMemo(
    () => ({ surfaceId: ask.requestId, sessionId: null }),
    [ask.requestId]
  )
  const identity = useMemo(
    () => ({
      name: ask.name,
      // No `id`: an uploaded picture is on that computer, so it shows as letters.
      avatar: mobileBotAvatarSource(ask),
      showName: true
    }),
    [ask]
  )
  if (answer === null) {
    return (
      <View style={messageStyles.row}>
        <MobileNativeChatEventRow
          icon={<MobileBotAvatar avatar={identity.avatar} size={TRANSCRIPT_GLYPH_SLOT} />}
          label={`${ask.name} · ${status}`}
          details={detail ? <Text style={[styles.label, metaScale]}>{detail}</Text> : null}
          disclosureKey={`group-remote-ask:${ask.requestId}`}
          fontScale={fontScale}
          wordsLines={2}
        >
          <MobileNativeChatEventName>{ask.name}</MobileNativeChatEventName> · {status}
        </MobileNativeChatEventRow>
      </View>
    )
  }
  return (
    <MobileNativeChatBotIdentityContext.Provider value={identity}>
      <View style={styles.turn}>
        {children}
        <MobileNativeChatTurnStatus pendingLabel={status} startedAt={null} fontScale={fontScale} />
        {detail ? (
          <Text style={[styles.notice, styles.turnNotice, metaScale]}>{detail}</Text>
        ) : null}
        {/* No image source: a path in the answer is on that computer, not the group's. */}
        <MobileNativeChatRowOverlaysHost conversation={conversation} linkOpenMode="ask">
          <MobileNativeChatMessage
            message={{
              id: `${ask.requestId}:answer`,
              role: 'assistant',
              blocks: [{ type: 'text', text: answer }],
              timestamp: null,
              source: 'transcript'
            }}
            fontScale={fontScale}
            withoutMeta
          />
        </MobileNativeChatRowOverlaysHost>
        {shortened ? (
          <Text style={[styles.notice, styles.turnNotice, metaScale]}>{shortened}</Text>
        ) : null}
      </View>
    </MobileNativeChatBotIdentityContext.Provider>
  )
}
