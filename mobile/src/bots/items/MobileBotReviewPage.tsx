import { useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import type { BotChatTreeChat } from '../../../../src/shared/bots/bot-chat-tree'
import type { BotItem } from '../../../../src/shared/bots/bot-items'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { pressedStyle, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { PhoneAsk } from './phone-needs-you-asks'
import type { PhoneBotItems } from './use-phone-bot-items'
import { chatSessionId } from './use-phone-chat-prompts'
import { MobileBotItemReviewCard } from './MobileBotItemReviewCard'
import { MobileBotSessionReviewCard } from './MobileBotSessionReviewCard'

type ReviewCandidate =
  | { key: string; kind: 'chat'; chat: BotChatTreeChat; title: string }
  | { key: string; kind: 'item'; item: BotItem }

export function mobileBotReviewCandidates(
  asks: readonly PhoneAsk[],
  items: Pick<PhoneBotItems, 'read' | 'error'>
): ReviewCandidate[] {
  const chats: ReviewCandidate[] = asks.flatMap((ask) =>
    ask.open && 'chat' in ask.open && (ask.approval || ask.question)
      ? [
          {
            key: `chat:${ask.open.chat.chatId}`,
            kind: 'chat',
            chat: ask.open.chat,
            title: ask.title
          }
        ]
      : []
  )
  const questions: ReviewCandidate[] =
    items.error === null
      ? (items.read?.items ?? [])
          .filter((item) => item.status === 'needs_you' && (item.question || item.waitingAsk))
          .map((item) => ({ key: `item:${item.uid}`, kind: 'item', item }))
      : []
  return [...chats, ...questions]
}

export function MobileBotReviewPage({
  asks,
  items,
  client,
  hostKey,
  hostId,
  hostName,
  botId,
  botName,
  reads,
  online,
  showToast,
  onBack,
  onOpenChat,
  onOpenItem
}: {
  asks: readonly PhoneAsk[]
  items: PhoneBotItems
  client: RpcClient | null
  hostKey: string
  hostId: string
  hostName: string
  botId: string
  botName: string
  reads: number
  online: boolean
  showToast: (message: string) => void
  onBack: () => void
  onOpenChat: (chat: BotChatTreeChat) => void
  onOpenItem: (item: BotItem) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const candidates = mobileBotReviewCandidates(asks, items)
  const [selected, setSelected] = useState<{ key: string; at: number } | null>(null)
  const found = candidates.findIndex((candidate) => candidate.key === selected?.key)
  // An answered request leaves the list; the next one takes its place rather than jumping to the first.
  const at = found !== -1 ? found : Math.min(selected?.at ?? 0, Math.max(0, candidates.length - 1))
  const select = (next: number) => setSelected({ key: candidates[next]!.key, at: next })
  const current = candidates[at]
  return (
    <View style={styles.page}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          onPress={onBack}
          style={({ pressed }) => [styles.nav, pressed && pressedStyle]}
        >
          <Text style={styles.navText}>{t('common.back', 'Back')}</Text>
        </Pressable>
        <Text style={styles.heading}>{t('bots.needs.review', 'Review requests')}</Text>
        <Text style={styles.count}>{current ? `${at + 1}/${candidates.length}` : '0/0'}</Text>
      </View>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        {current?.kind === 'chat' ? (
          <MobileBotSessionReviewCard
            key={`${hostKey}:${current.key}`}
            client={client}
            hostKey={hostKey}
            sessionId={chatSessionId(current.chat)}
            title={current.title}
            botName={botName}
            online={online}
            onOpenOriginal={() => onOpenChat(current.chat)}
          />
        ) : current?.kind === 'item' ? (
          <MobileBotItemReviewCard
            key={`${hostKey}:${current.key}`}
            item={current.item}
            client={client}
            hostKey={hostKey}
            hostId={hostId}
            botId={botId}
            hostName={hostName}
            reads={reads}
            online={online}
            showToast={showToast}
            onOpenOriginal={() => onOpenItem(current.item)}
          />
        ) : (
          <Text style={styles.empty}>{t('bots.items.empty.needsYou', 'Nothing needs you.')}</Text>
        )}
      </ScrollView>
      {candidates.length > 1 ? (
        <View style={styles.steps}>
          <Pressable disabled={at === 0} onPress={() => select(at - 1)} style={styles.nav}>
            <Text style={styles.navText}>{t('common.previous', 'Previous')}</Text>
          </Pressable>
          <Pressable
            disabled={at === candidates.length - 1}
            onPress={() => select(at + 1)}
            style={styles.nav}
          >
            <Text style={styles.navText}>{t('common.next', 'Next')}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  page: { flex: 1, backgroundColor: colors.sheetSurface },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md },
  heading: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.titleSize,
    fontWeight: '600'
  },
  count: { color: colors.textSecondary, fontSize: typography.metaSize },
  scroll: { flex: 1 },
  content: { paddingBottom: spacing.lg },
  nav: { minHeight: 44, minWidth: 64, justifyContent: 'center', alignItems: 'center' },
  navText: { color: colors.textPrimary, fontSize: typography.bodySize },
  empty: { color: colors.textSecondary, padding: spacing.lg, fontSize: typography.bodySize },
  steps: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: spacing.lg }
}))
