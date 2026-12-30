// A shared agent's page on a teammate's phone: New chat, then their own chats with it. It opens while
// the owner's computer is away too, saying so; a message sent then waits for it.
import { useCallback, useMemo } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import { SquarePen } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAppActive } from '../../hooks/use-now'
import { useRouteShown } from '../../navigation/route-shown'
import { useLastConnectedAt } from '../../transport/connection/client-context-connection-metrics'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { feedback, pressedStyle, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { botSessionStart } from '../core/bot-sheet-operations'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import { hostBotsKey, openBotHomeChat } from '../core/host-bots-read'
import type { BotChatTreeChat } from '../../../../src/shared/bots/chat-tree/bot-chat-tree'
import { MobileBotChatTree, type BotChatTreeNote } from '../chat-tree/MobileBotChatTree'
import { usePhoneBotChatTree } from '../chat-tree/use-phone-bot-chat-tree'
import {
  MobileSharedAgentNavBar,
  MobileSharedAgentOfflineLine,
  MobileSharedAgentUnavailable
} from './MobileSharedAgentChrome'
import { MobileNativeChatDeliveryNotice } from '../../session/native-chat/transcript/notices/MobileNativeChatDeliveryNotice'
import { sharedAgentChatHeld, sharedAgentChats } from './shared-agent-chat-held'
import { useSharedAgentPage } from './use-shared-agent-page'
import type { BotChatSearchAsk } from '../../../../src/shared/bots/chats/use-bot-chat-search'

export function sharedAgentChatHref(
  hostId: string,
  environmentId: string,
  sessionId: string,
  title?: string
) {
  const path = `/h/${encodeURIComponent(hostId)}/shared/${encodeURIComponent(environmentId)}/${encodeURIComponent(sessionId)}`
  return title ? `${path}?title=${encodeURIComponent(title)}` : path
}

export function MobileSharedAgentPage() {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const insets = useSafeAreaInsets()
  const router = useRouteHandoff()
  const params = useLocalSearchParams<{ hostId: string; environmentId: string; name?: string }>()
  const page = useSharedAgentPage(params.hostId, params.environmentId)
  const agent = page.kind === 'agent' ? page : null
  const shown = useRouteShown()
  const active = useAppActive()
  const showing = active && shown
  const lastConnectedAt = useLastConnectedAt(showing && agent?.live ? params.hostId : undefined)
  const tree = usePhoneBotChatTree({
    client: agent?.client ?? null,
    botId: agent?.view.botId ?? '',
    showing,
    reads: lastConnectedAt ?? 0,
    // While away the phone answers once from the host's last list.
    followReplies: agent?.live
  })
  const held = agent?.view.held
  const listed = tree.kind === 'tree' ? tree.chats : null
  const chats = useMemo(() => sharedAgentChats(listed ?? [], held ?? []), [listed, held])
  const note = useCallback<BotChatTreeNote>(
    (chat) => {
      const word = sharedAgentChatHeld(held ?? [], chat.chatId)
      return word
        ? {
            line: word.text,
            aside: (
              <MobileNativeChatDeliveryNotice
                notice={
                  word.state === 'waiting'
                    ? { text: t('chat.sharedHeld.waitingShort', 'Waiting'), waiting: true }
                    : { text: t('chat.sharedHeld.notSent', 'Not sent'), waiting: false }
                }
              />
            )
          }
        : null
    },
    [held, t]
  )
  const back = () => router.back()
  const open = (sessionId: string, title?: string) =>
    router.push(sharedAgentChatHref(params.hostId, params.environmentId, sessionId, title))
  const startChat = async () => {
    if (!agent?.client) {
      return
    }
    const { sessionId } = botSessionStart.interpret(
      await botSessionStart.request(agent.client, { botId: agent.view.botId })
    )
    open(sessionId)
  }
  // Their Home row before its first open has no chat yet: the host starts it, then it opens. Away, the
  // host can't start one, so the row shows disabled.
  const unmadeHome = (chat: BotChatTreeChat) => chat.origin === 'home' && !chat.chatId
  const opens = (chat: BotChatTreeChat) => !unmadeHome(chat) || agent?.live === true
  const openChat = (chat: BotChatTreeChat) => {
    if (!unmadeHome(chat)) {
      open(chat.chatId, chat.title)
      return
    }
    if (!agent?.client || !agent.live) {
      return
    }
    void openBotHomeChat(agent.client, agent.view.botId)
      .then((opened) => {
        if ('sessionId' in opened) {
          open(opened.sessionId, chat.title)
        }
      })
      .catch(() => {})
  }
  if (page.kind !== 'agent') {
    return <MobileSharedAgentUnavailable page={page} name={params.name} onBack={back} />
  }
  const { view, bot } = page
  const name = bot?.name ?? view.botName
  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <MobileSharedAgentNavBar
        name={name}
        avatar={mobileBotAvatarSource(bot ?? { id: view.botId, name, avatar: null })}
        subtitle={t('bots.share.sharedBy', 'Shared by {{name}}', { name: view.ownerName })}
        onBack={back}
        labeledBack
      />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xl }}>
        {page.live ? null : <MobileSharedAgentOfflineLine view={view} />}
        <Pressable
          accessibilityRole="button"
          // Away, a new chat can only wait for the host when its messages are held.
          disabled={!page.live && !view.holds}
          accessibilityState={{ disabled: !page.live && !view.holds }}
          style={({ pressed }) => [
            styles.newChat,
            !page.live && !view.holds ? styles.newChatDisabled : null,
            pressed && pressedStyle
          ]}
          onPress={() => void startChat().catch(() => {})}
        >
          <SquarePen size={18} color={colors.accentBlue} />
          <Text style={styles.newChatText}>{t('bots.shared.newChat', 'New chat')}</Text>
        </Pressable>
        {chats.length > 0 ? (
          <View style={styles.chats}>
            <MobileBotChatTree
              bot={{ id: view.botId, name }}
              hostKey={hostBotsKey(params.hostId, `runtime:${view.environmentId}`)}
              chats={chats}
              loadMore={tree.kind === 'tree' ? tree.loadMore : () => {}}
              search={tree.kind === 'tree' ? tree.search : NO_SEARCH}
              query=""
              actions={{ openChat, opens, openWorker: () => {} }}
              heading={t('bots.shared.yourChats', 'Your chats')}
              note={note}
            />
          </View>
        ) : null}
      </ScrollView>
    </View>
  )
}

// Their list has no search field (see `heading`), so nothing asks it.
const NO_SEARCH: BotChatSearchAsk = async () => ({ chats: [], matches: [], more: 0 })

const stylesSheet = themedStyleSheet((colors) => ({
  screen: { flex: 1, backgroundColor: colors.bgBase },
  newChat: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginHorizontal: spacing.lg,
    marginVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: 12,
    backgroundColor: colors.bgPanel
  },
  newChatText: { fontSize: 16, color: colors.accentBlue },
  newChatDisabled: { opacity: feedback.disabledOpacity },
  chats: { marginHorizontal: spacing.lg }
}))
