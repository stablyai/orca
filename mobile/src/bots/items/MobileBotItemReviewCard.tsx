import { Text, View } from 'react-native'
import type { BotItem } from '../../../../src/shared/bots/bot-items'
import { isBotItemReplyingTo } from '../../../../src/shared/bots/bot-item-replying'
import type { BotItemQuestionStepsSend } from '../../../../src/shared/bots/use-bot-item-question-steps'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileBotTextButton } from '../MobileBotTextButton'
import { botItemOpenAsk, useMobileBotItemAskSlot } from './MobileBotItemAskCard'
import { botItemAskCardKey } from './bot-item-ask-card-drafts'
import { botItemCommentDraftKey } from './bot-item-comment-drafts'
import { usePhoneBotItemView } from './use-phone-bot-item-view'
import { usePhoneBotItemPendingComments } from './use-phone-bot-item-pending-comments'
import { useBotItemQuestionSteps } from './use-phone-bot-item-question-steps'

export function MobileBotItemReviewCard({
  item,
  client,
  hostKey,
  hostId,
  botId,
  hostName,
  reads,
  online,
  showToast,
  onOpenOriginal
}: {
  item: BotItem
  client: RpcClient | null
  hostKey: string
  hostId: string
  botId: string
  hostName: string
  reads: number
  online: boolean
  showToast: (message: string) => void
  onOpenOriginal: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const view = usePhoneBotItemView({ client, uid: item.uid, reads })
  const itemKey = botItemAskCardKey(hostKey, botId, item.uid)
  const pending = usePhoneBotItemPendingComments({
    client,
    key: itemKey,
    uid: item.uid,
    events: view.events,
    hostName,
    showToast,
    draftKey: botItemCommentDraftKey(hostId, item.uid),
    refresh: view.retry
  })
  const send: BotItemQuestionStepsSend = (text, paths = [], ...rest) =>
    pending.send(text, paths, view.events.at(-1)?.id ?? null, ...rest)
  const { quick } = useBotItemQuestionSteps(
    itemKey,
    view.item,
    view.events,
    send,
    pending.shown,
    true
  )
  const ask = view.item ? botItemOpenAsk(view.item, view.events) : null
  const replying = pending.shown.some((entry) => isBotItemReplyingTo(entry, ask?.askId ?? null))
  const slot = useMobileBotItemAskSlot({
    itemKey,
    ask,
    online: online && !view.failed,
    replying,
    loaded: view.item !== null,
    host: view.item ? { item: view.item, events: view.events } : null,
    onOpenWithCard: () => {},
    send: quick
  })
  return (
    <View style={styles.content}>
      <Text style={styles.meta}>
        {item.madeBy?.name ?? item.owner.name ?? t('home.tabs.bots', 'Bots')}
      </Text>
      <Text style={styles.title}>{view.item?.title ?? item.title}</Text>
      {view.item?.question?.text ? (
        <Text style={styles.context}>{view.item.question.text}</Text>
      ) : null}
      {slot.askShown ? (
        slot.card
      ) : (
        <Text style={styles.context}>
          {view.failed
            ? t('bots.items.open.noAnswer', '{{host}} didn’t answer.', { host: hostName })
            : replying
              ? t('bots.items.loading', 'Loading items…')
              : t('bots.needs.answerInOriginal', 'Open this request to answer it.')}
        </Text>
      )}
      <MobileBotTextButton label={t('bots.needs.open', 'Open')} onPress={onOpenOriginal} />
      {view.failed ? (
        <MobileBotTextButton label={t('bots.items.retry', 'Retry')} onPress={view.retry} />
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  content: { gap: spacing.md, padding: spacing.lg },
  meta: { color: colors.textSecondary, fontSize: typography.metaSize },
  title: { color: colors.textPrimary, fontSize: typography.titleSize, fontWeight: '600' },
  context: { color: colors.textSecondary, fontSize: typography.bodySize }
}))
