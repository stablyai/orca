// The plan a bot shows with `orca bot import plan`, as the desktop's card: what comes over, what changes and
// what stays behind, a tick on each thing that can come. Import tells the bot the desktop's same sentence.
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Check, Download } from 'lucide-react-native'
import {
  BOT_IMPORT_PLAN_GROUPS,
  botImportAnswer,
  type BotImportPlan,
  type BotImportPlanGroup
} from '../../../../../../src/shared/bots/bot-import-cards'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { chatMetaType, chatRowType } from '../messages/mobile-native-chat-message-styles'
import {
  BOT_CARD_GLYPH_SIZE,
  MobileBotCardCapsule,
  MobileBotCardFrame,
  MobileBotCardMeta
} from './MobileBotCardFrame'
import { MobileBotCardBlocker, MobileBotCardFooter } from './MobileBotCardParts'
import { useMobileBotOfferAnswer } from './use-mobile-bot-offer-answer'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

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
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const answer = useMobileBotOfferAnswer(plan.botId, cardId)
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set())
  // Not now leaves a capsule; tapping it brings the plan back, which can still be imported.
  const [reopened, setReopened] = useState(false)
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
  const meta = chatMetaType(fontScale)
  const body = chatRowType(fontScale)
  // A request the bot may not have heard keeps the card, which says so.
  if (sent !== null && !answer.error) {
    return (
      <MobileBotCardCapsule
        label={`${plan.name} · ${
          chosen.length === 1
            ? t('chat.botCards.importPlan.askedOne', 'Asked to import 1 item')
            : t('chat.botCards.importPlan.askedMany', 'Asked to import {{count}} items', {
                count: chosen.length
              })
        }`}
        fontScale={fontScale}
        testID={`bot-import-plan-card:${cardId}`}
      />
    )
  }
  // A dismissal the bot may not have heard keeps the card, which says so.
  if (answer.dismissed && !answer.error && !reopened) {
    return (
      <MobileBotCardCapsule
        label={t('chat.botCards.importPlan.dismissedCapsule', 'Import from {{app}} not now', {
          app: plan.app
        })}
        onPress={() => setReopened(true)}
        fontScale={fontScale}
        testID={`bot-import-plan-card:${cardId}`}
      />
    )
  }
  return (
    <MobileBotCardFrame
      tile={<Download size={BOT_CARD_GLYPH_SIZE} color={colors.textSecondary} strokeWidth={2} />}
      title={plan.name}
      why={
        plan.again
          ? t('chat.botCards.importPlan.fromAgain', 'From {{app}}, again', { app: plan.app })
          : t('chat.botCards.importPlan.from', 'From {{app}}', { app: plan.app })
      }
      footer={
        <MobileBotCardFooter
          actions={[
            {
              label:
                chosen.length === 1
                  ? t('chat.botCards.importPlan.importOne', 'Import 1 item')
                  : t('chat.botCards.importPlan.importMany', 'Import {{count}} items', {
                      count: chosen.length
                    }),
              disabled: chosen.length === 0 || !answer.ready || sent !== null,
              onPress: () =>
                answer.send(
                  botImportAnswer(plan, leftOut),
                  chosen.map((item) => String(item.index))
                )
            },
            !answer.dismissed &&
              sent === null && {
                label: t('chat.botCards.offer.notNow', 'Not now'),
                disabled: !answer.ready,
                onPress: answer.dismiss
              }
          ]}
          fontScale={fontScale}
        />
      }
      fontScale={fontScale}
      testID={`bot-import-plan-card:${cardId}`}
    >
      {BOT_IMPORT_PLAN_GROUPS.map((group) => {
        const entries = items.filter((item) => item.group === group)
        if (entries.length === 0) {
          return null
        }
        return (
          <View key={group} style={styles.group}>
            <Text style={[styles.groupTitle, meta]}>{groupTitle(t, group, plan.app)}</Text>
            {entries.map((item) => {
              const on = ticks(group) && !leftOut.has(item.index)
              const text = (
                <View style={styles.itemText}>
                  <Text style={[on ? styles.what : styles.whatOff, body]}>
                    {item.what}
                    {item.to ? <Text style={styles.to}>{` → ${item.to}`}</Text> : null}
                  </Text>
                  <Text style={[styles.why, meta]}>{item.why}</Text>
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
                  style={({ pressed }) => [styles.item, pressed && pressedStyle]}
                >
                  <View style={[styles.box, on && styles.boxOn]}>
                    {on ? <Check size={11} color={colors.bgBase} strokeWidth={3} /> : null}
                  </View>
                  {text}
                </Pressable>
              ) : (
                <View key={item.index} style={styles.item}>
                  <Text style={[styles.dash, body]}>–</Text>
                  {text}
                </View>
              )
            })}
          </View>
        )
      })}
      <MobileBotCardMeta fontScale={fontScale} lines={2}>
        {t(
          'chat.botCards.importPlan.selected',
          '{{chosen}} of {{total}} selected · keys and logins are never copied',
          { chosen: chosen.length, total: bringable.length }
        )}
      </MobileBotCardMeta>
      {answer.error ? (
        <MobileBotCardBlocker tone="red" text={answer.error} fontScale={fontScale} />
      ) : null}
    </MobileBotCardFrame>
  )
}

const BOX = 16

const stylesSheet = themedStyleSheet((colors) => ({
  group: { gap: spacing.xs },
  groupTitle: { color: colors.textSecondary, fontWeight: '500' },
  item: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 3 },
  box: {
    width: BOX,
    height: BOX,
    marginTop: 2,
    borderRadius: radii.mark,
    borderWidth: 1.5,
    borderColor: colors.textSecondary,
    alignItems: 'center',
    justifyContent: 'center'
  },
  boxOn: { backgroundColor: colors.textPrimary, borderColor: colors.textPrimary },
  dash: { width: BOX, textAlign: 'center', color: colors.textMuted },
  itemText: { flex: 1, minWidth: 0, gap: 1 },
  what: { color: colors.textPrimary },
  whatOff: { color: colors.textMuted },
  to: { color: colors.textMuted },
  why: { color: colors.textMuted }
}))
