// A shared agent's page on a teammate's phone: New chat, then their own chats with it. It opens while
// the owner's computer is away too, saying so; a message sent then waits for it.
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import { SquarePen } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAppActive } from '../../hooks/use-now'
import { LoadingSpinner } from '../../components/feedback/LoadingSpinner'
import { TransientToast, useTransientToast } from '../../components/feedback/TransientToast'
import { failToast } from '../../components/feedback/fail-toast'
import { RouteBackActiveContext, useRouteShown } from '../../navigation/route-shown'
import { useLastConnectedAt } from '../../transport/connection/client-context-connection-metrics'
import { missingMethodText } from '../../transport/rpc/mobile-method-unavailable'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { feedback, pressedStyle, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { botSessionStart } from '../core/bot-sheet-operations'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import { hostBotsKey, openBotHomeChat } from '../core/host-bots-read'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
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
import type { BotChatSearchAsk } from '#shared/bots/chats/use-bot-chat-search'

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
  const { message, showToast } = useTransientToast()
  const [starting, setStarting] = useState<'new' | 'home' | null>(null)
  const asked = useRef<symbol | null>(null)
  const inFront = useContext(RouteBackActiveContext) && shown
  // A chat asked for here never opens over what was opened since.
  useEffect(
    () => () => {
      asked.current = null
      setStarting(null)
    },
    [inFront]
  )
  const start = async (
    what: 'new' | 'home',
    ask: () => Promise<{ sessionId: string } | { refusal: string }>,
    title?: string
  ) => {
    if (asked.current) {
      return
    }
    const mine = Symbol()
    asked.current = mine
    setStarting(what)
    const opened = await ask().catch((error: unknown) => ({
      refusal: missingMethodText(error, t) ?? t('bots.chatStartFailed', 'Couldn’t start the chat')
    }))
    if (asked.current !== mine) {
      return
    }
    asked.current = null
    setStarting(null)
    if ('sessionId' in opened) {
      open(opened.sessionId, title)
    } else {
      failToast(showToast, opened.refusal)
    }
  }
  // Their Home row before its first open has no chat yet: the host starts it, then it opens. Away, the
  // host can't start one, so the row shows disabled.
  const unmadeHome = (chat: BotChatTreeChat) => chat.origin === 'home' && !chat.chatId
  const opens = (chat: BotChatTreeChat) => !unmadeHome(chat) || agent?.live === true
  const waits = (chat: BotChatTreeChat) => starting === 'home' && unmadeHome(chat)
  const openChat = (chat: BotChatTreeChat) => {
    if (!unmadeHome(chat)) {
      open(chat.chatId, chat.title)
      return
    }
    if (!agent?.client || !agent.live) {
      return
    }
    const { client } = agent
    void start('home', () => openBotHomeChat(client, agent.view.botId), chat.title)
  }
  if (page.kind !== 'agent') {
    return <MobileSharedAgentUnavailable page={page} name={params.name} onBack={back} />
  }
  const { view, bot, client } = page
  const name = bot?.name ?? view.botName
  // Away, a new chat can only wait for the host when its messages are held.
  const canStart = client !== null && (page.live || view.holds)
  const startChat = () =>
    client &&
    void start('new', async () => {
      const reply = await botSessionStart.request(client, { botId: view.botId })
      return botSessionStart.interpret(reply)
    })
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
          disabled={!canStart}
          accessibilityState={{ disabled: !canStart, busy: starting !== null }}
          style={({ pressed }) => [
            styles.newChat,
            !canStart && starting === null ? styles.newChatDisabled : null,
            pressed && pressedStyle
          ]}
          onPress={startChat}
        >
          {starting === 'new' ? (
            <LoadingSpinner size={18} color={colors.accentBlue} />
          ) : (
            <SquarePen size={18} color={colors.accentBlue} />
          )}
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
              actions={{ openChat, opens, waits }}
              heading={t('bots.shared.yourChats', 'Your chats')}
              note={note}
            />
          </View>
        ) : null}
      </ScrollView>
      <TransientToast message={message} bottomInset={insets.bottom} />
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
