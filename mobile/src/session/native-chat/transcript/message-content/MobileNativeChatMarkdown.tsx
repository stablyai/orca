import { useSyncExternalStore, type ComponentProps } from 'react'
import { View, type TextStyle } from 'react-native'
import { botInitial } from '../../../../../../src/shared/bots/bot-avatar-fallback'
import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { mobileBotAvatarSource } from '../../../../bots/host-bot-row-facts'
import { readListedHostBots, subscribeHostBots } from '../../../../bots/host-bot-store'
import { MobileMarkdownBotAvatarContext } from '../../../../components/markdown/parsing/mobile-markdown-mentions'
import { useMobileBotCardHost } from '../bot-cards/mobile-bot-card-host'
import { MobileMarkdown } from '../../../../components/markdown/MobileMarkdown'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'

const avatarStyle: TextStyle = { marginRight: 4, userSelect: 'none', verticalAlign: 'middle' }

function MentionAvatar({ localId, name, size }: { localId?: string; name: string; size: number }) {
  const host = useMobileBotCardHost()
  const bot = useSyncExternalStore(
    subscribeHostBots,
    () =>
      localId && host
        ? readListedHostBots(host.hostKey).find((entry) => entry.id === localId)
        : undefined,
    () => undefined
  )
  return (
    <View aria-hidden style={[avatarStyle, { width: size, height: size }]}>
      <MobileBotAvatar
        avatar={bot ? mobileBotAvatarSource(bot) : { kind: 'text', text: botInitial(name) }}
        size={size}
        circular
        inline
      />
    </View>
  )
}

/** Chat markdown: generic markdown with the chat's file opener, so file paths in any chat text open,
 *  and desktop chat's math delimiters. */
export function MobileNativeChatMarkdown(
  props: Omit<ComponentProps<typeof MobileMarkdown>, 'onOpenFile' | 'chatMath'>
): React.JSX.Element {
  return (
    <MobileMarkdownBotAvatarContext.Provider value={MentionAvatar}>
      <MobileMarkdown {...props} chatMath onOpenFile={useMobileNativeChatOpenFile()} />
    </MobileMarkdownBotAvatarContext.Provider>
  )
}
