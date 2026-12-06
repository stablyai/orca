// A bot on a paired computer, asked by mail: its answer when it arrives, else one quiet line saying where
// the question stands, in the desktop's words. No live work, tools or approvals show; they stay on that computer.
import { useMemo } from 'react'
import type { BotGroupRemoteAsk } from '../../../src/shared/bots/bot-group'
import { botGroupRemoteAskLines } from '../../../src/shared/bots/bot-group-remote-ask-lines'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileNativeChatBotIdentityContext } from '../session/native-chat/mobile-native-chat-bot-identity'
import { MobileNativeChatRowOverlaysHost } from '../session/native-chat/transcript/message-actions/MobileNativeChatRowOverlaysHost'
import { MobileNativeChatMessage } from '../session/native-chat/transcript/messages/MobileNativeChatMessage'
import { MobileNativeChatTurnStatus } from '../session/native-chat/transcript/messages/MobileNativeChatTurnStatus'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import { MobileBotAvatar } from './MobileBotAvatar'
import {
  MobileNativeChatEventName,
  MobileNativeChatEventRow
} from '../session/native-chat/transcript/messages/MobileNativeChatEventRow'
import { scaledType } from '../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { Text, View } from '../ui/primitives'

export function MobileBotGroupRemoteAsk({
  ask,
  fontScale
}: {
  ask: BotGroupRemoteAsk
  fontScale: number
}) {
  const t = useMobileTranslation()
  const { answer, status, detail, shortened } = botGroupRemoteAskLines(ask, t)
  // Paper's caption (12/16), grown with the transcript's pinch zoom.
  const metaScale = scaledType(12, fontScale, 4)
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
      <View className="px-4 py-2">
        <MobileNativeChatEventRow
          icon={<MobileBotAvatar avatar={identity.avatar} size={16} />}
          label={`${ask.name} · ${status}`}
          details={
            detail ? (
              <Text className="text-muted-foreground" style={metaScale}>
                {detail}
              </Text>
            ) : null
          }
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
      <View className="py-3">
        <MobileNativeChatTurnStatus pendingLabel={status} startedAt={null} fontScale={fontScale} />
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
          <Text className="px-4 py-2 text-muted-foreground" style={metaScale}>
            {shortened}
          </Text>
        ) : null}
      </View>
    </MobileNativeChatBotIdentityContext.Provider>
  )
}
