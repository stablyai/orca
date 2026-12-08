// The plan a bot shows with `orca bot import plan`, as the desktop's card: what comes over, what changes and
// what stays behind, a tick on each thing that can come. Import tells the bot the desktop's same sentence.
import { useState } from 'react'
import { cn, Pressable, Text as Span, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Check, Download } from 'lucide-react-native'
import {
  BOT_IMPORT_PLAN_GROUPS,
  botImportAnswer,
  type BotImportPlan,
  type BotImportPlanGroup
} from '../../../../../../src/shared/bots/bot-import-cards'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { transcriptPressed, zoomedText } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatNoticePill } from '../notices/MobileNativeChatNoticePill'
import { MobileBotCardActions, MobileBotCardFrame, MobileBotCardMeta } from './MobileBotCardFrame'
import { useMobileBotOfferAnswer } from './use-mobile-bot-offer-answer'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { ICON_STROKE } from '../../../../ui/icon'

function groupTitle(t: Translate, group: BotImportPlanGroup, app: string): string {
  switch (group) {
    case 'comes':
      return t('chat.botCards.importPlan.comes', 'Comes over')
    case 'changed':
      return t('chat.botCards.importPlan.changed', 'Comes over with changes')
    case 'already':
      return t('chat.botCards.importPlan.already', 'Already here')
    case 'stays':
      return t('chat.botCards.importPlan.stays', 'Stays in {{app}}', { app })
  }
}

const ticks = (group: BotImportPlanGroup): boolean => group === 'comes' || group === 'changed'

export function MobileBotImportPlanCard({
  plan,
  cardId,
  fontScale
}: {
  plan: BotImportPlan
  cardId: string
  fontScale: number
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const answer = useMobileBotOfferAnswer(plan.botId, cardId)
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set())
  const items = plan.items.map((item, index) => ({ ...item, index }))
  const bringable = items.filter((item) => ticks(item.group))
  const { sent } = answer
  // Once sent, the ticks are the answer kept on the bot, so every device shows what was asked.
  const leftOut = sent
    ? new Set(
        bringable.filter((item) => !sent.includes(String(item.index))).map((item) => item.index)
      )
    : unticked
  const chosen = bringable.filter((item) => !leftOut.has(item.index))
  const toggle = (index: number) => {
    const next = new Set(leftOut)
    if (next.has(index)) {
      next.delete(index)
    } else {
      next.add(index)
    }
    setUnticked(next)
  }
  const meta = zoomedText('caption', fontScale)
  const body = zoomedText('subhead', fontScale)
  return (
    <MobileBotCardFrame
      avatar={<Download size={16} color={colors.mutedForeground} strokeWidth={ICON_STROKE} />}
      heading={
        plan.again
          ? t('chat.botCards.importPlan.fromAgain', 'From {{app}}, again', { app: plan.app })
          : t('chat.botCards.importPlan.from', 'From {{app}}', { app: plan.app })
      }
      title={plan.name}
      fontScale={fontScale}
      testID={`bot-import-plan-card:${cardId}`}
    >
      {BOT_IMPORT_PLAN_GROUPS.map((group) => {
        const entries = items.filter((item) => item.group === group)
        if (entries.length === 0) {
          return null
        }
        return (
          <View key={group} className="gap-1">
            <Text variant="caption" weight="semibold" tone="muted" style={meta}>
              {groupTitle(t, group, plan.app)}
            </Text>
            {entries.map((item) => {
              const on = ticks(group) && !leftOut.has(item.index)
              const text = (
                <View className="min-w-0 flex-1">
                  <Text variant="subhead" tone={on ? 'foreground' : 'muted'} style={body}>
                    {item.what}
                    {item.to ? (
                      <Span className="text-muted-foreground">{` → ${item.to}`}</Span>
                    ) : null}
                  </Text>
                  <Text variant="caption" tone="muted" style={meta}>
                    {item.why}
                  </Text>
                </View>
              )
              return ticks(group) ? (
                <Pressable
                  key={item.index}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on, disabled: sent !== null }}
                  disabled={sent !== null}
                  hitSlop={4}
                  onPress={() => toggle(item.index)}
                  className={ITEM}
                  style={({ pressed }) => pressed && transcriptPressed}
                >
                  <View className={cn(BOX, on ? 'border-brand bg-brand' : 'border-border-strong')}>
                    {on ? (
                      <Check size={16} color={colors.brandForeground} strokeWidth={ICON_STROKE} />
                    ) : null}
                  </View>
                  {text}
                </Pressable>
              ) : (
                <View key={item.index} className={ITEM}>
                  <Text variant="subhead" tone="muted" className="w-5 text-center" style={body}>
                    –
                  </Text>
                  {text}
                </View>
              )
            })}
          </View>
        )
      })}
      {sent === null ? (
        <>
          <MobileBotCardMeta fontScale={fontScale} lines={2}>
            {t(
              'chat.botCards.importPlan.selected',
              '{{chosen}} of {{total}} selected · keys and logins are never copied',
              { chosen: chosen.length, total: bringable.length }
            )}
          </MobileBotCardMeta>
          {answer.error ? (
            <Text variant="caption" tone="danger" style={meta}>
              {answer.error}
            </Text>
          ) : null}
          <MobileBotCardActions>
            {answer.dismissed ? null : (
              <MobileNativeChatNoticePill
                label={t('chat.botCards.offer.notNow', 'Not now')}
                disabled={!answer.ready}
                onPress={answer.dismiss}
              />
            )}
            <MobileNativeChatNoticePill
              label={
                chosen.length === 1
                  ? t('chat.botCards.importPlan.importOne', 'Import 1 item')
                  : t('chat.botCards.importPlan.importMany', 'Import {{count}} items', {
                      count: chosen.length
                    })
              }
              primary
              disabled={chosen.length === 0 || !answer.ready}
              onPress={() =>
                answer.send(
                  botImportAnswer(plan, leftOut),
                  chosen.map((item) => String(item.index))
                )
              }
            />
          </MobileBotCardActions>
        </>
      ) : (
        <View className="flex-row items-center gap-1">
          <Check size={16} color={colors.mutedForeground} strokeWidth={ICON_STROKE} />
          <MobileBotCardMeta fontScale={fontScale}>
            {chosen.length === 1
              ? t('chat.botCards.importPlan.askedOne', 'Asked to import 1 item')
              : t('chat.botCards.importPlan.askedMany', 'Asked to import {{count}} items', {
                  count: chosen.length
                })}
          </MobileBotCardMeta>
        </View>
      )}
    </MobileBotCardFrame>
  )
}

// A tick box: Paper has no checkbox, so a 20 pt control (radius sm) that fills brand when on.
const BOX = 'mt-0.5 size-5 items-center justify-center rounded-sm border'
const ITEM = 'flex-row items-start gap-3 py-1'
