// The plan a bot shows with `orca bot import plan`: one button brings it all, and a tap on its words picks
// what comes. The bot hears the desktop's same sentence.
import { useState } from 'react'
import { View } from 'react-native'
import { Download } from 'lucide-react-native'
import {
  botImportAnswer,
  type BotImportPlan,
  type BotImportPlanGroup
} from '../../../../../../src/shared/bots/create/bot-import-cards'
import { formatList } from '../../../../i18n/list-format'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { CHAT_CARD_ICON } from '../kit/mobile-native-chat-card-layout'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { MobileNativeChatCard, mobileNativeChatSavedForLater } from '../kit/MobileNativeChatCard'
import {
  MobileNativeChatDetailsSheet,
  MobileNativeChatSheetGroups,
  MobileNativeChatSheetNote,
  useMobileNativeChatDetailsSheet
} from '../kit/MobileNativeChatDetailsSheet'
import { NOTIFICATION_MARK } from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatSettledLine } from '../kit/MobileNativeChatSettledLine'
import { useMobileBotOfferAnswer } from './use-mobile-bot-offer-answer'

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
  const locale = intlLocaleFor(useMobileUiLocale())
  const answer = useMobileBotOfferAnswer(plan.botId, cardId)
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set())
  const sheet = useMobileNativeChatDetailsSheet()
  const testID = `bot-import-plan-card:${cardId}`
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
  const commit = () =>
    answer.send(
      botImportAnswer(plan, leftOut),
      chosen.map((item) => String(item.index))
    )
  const ready = answer.ready && sent === null
  /** What doesn't come, and why. */
  const rest = [
    {
      title: t('chat.botCards.importPlan.leftOutTitle', 'Left out'),
      things: sent === null ? [] : bringable.filter((item) => leftOut.has(item.index))
    },
    {
      title: t('chat.botCards.importPlan.alreadyTitle', 'Already here'),
      things: items.filter((item) => item.group === 'already')
    },
    {
      title: t('chat.botCards.importPlan.staysTitle', 'Stays in {{app}}', { app: plan.app }),
      things: items.filter((item) => item.group === 'stays')
    }
  ]
  const names = chosen.map((item) => item.what)
  const bringing = t('chat.botCards.importPlan.bringing', 'Bringing {{name}} over', {
    name: plan.name
  })
  const mark = (size: number, color: string) => (
    <Download size={size} color={color} strokeWidth={2} />
  )
  return (
    <>
      <MobileNativeChatCard
        icon={mark(CHAT_CARD_ICON, colors.textPrimary)}
        title={
          plan.again
            ? t('chat.botCards.importPlan.bringAgain', 'Bring {{name}} over from {{app}} again', {
                name: plan.name,
                app: plan.app
              })
            : t('chat.botCards.importPlan.bring', 'Bring {{name}} over from {{app}}', {
                name: plan.name,
                app: plan.app
              })
        }
        text={
          names.length > NAMED
            ? t('chat.botCards.importPlan.things', '{{count}} things come over.', {
                count: names.length
              })
            : names.length > 0
              ? `${formatList(t, names, locale, { type: 'conjunction' })}.`
              : t('chat.botCards.importPlan.nothingPicked', 'Nothing is picked.')
        }
        problem={answer.error ? { tone: 'red', text: answer.error } : null}
        later={{
          label: mobileNativeChatSavedForLater(t, plan.name),
          icon: mark(NOTIFICATION_MARK, colors.textMuted),
          closed: answer.dismissed,
          disabled: !answer.ready,
          onClose: answer.dismissed ? undefined : answer.dismiss
        }}
        onOpen={sheet.show}
        onOpenHint={t('chat.botCards.importPlan.pick', 'Pick what comes over')}
        actions={[
          {
            label: t('chat.botCards.importPlan.bringOver', 'Bring it over'),
            disabled: chosen.length === 0 || !ready,
            onPress: commit
          }
        ]}
        settled={
          // A request the bot may not have heard keeps the card, which says so.
          sent !== null && !answer.error ? (
            <MobileNativeChatSettledLine
              label={bringing}
              // What was asked for stays readable, with nothing left to change.
              onPress={sheet.show}
              fontScale={fontScale}
              testID={testID}
            />
          ) : null
        }
        fontScale={fontScale}
        testID={testID}
      />
      <MobileNativeChatDetailsSheet
        sheet={sheet}
        title={
          sent === null ? t('chat.botCards.importPlan.pick', 'Pick what comes over') : bringing
        }
      >
        <MobileNativeChatSheetGroups>
          <ListGroup>
            {(sent === null ? bringable : chosen).map((item) => {
              const on = !leftOut.has(item.index)
              return (
                <ListRow
                  key={item.index}
                  {...told(item)}
                  {...(sent === null
                    ? {
                        accessibilityRole: 'checkbox' as const,
                        // Two things can share a name; where each goes tells them apart.
                        accessibilityLabel: `${item.what}. ${[item.to, item.why].filter(Boolean).join('. ')}`,
                        checked: on,
                        selected: on,
                        onPress: () => toggle(item.index)
                      }
                    : {})}
                />
              )
            })}
          </ListGroup>
          {rest.map(({ title, things }) =>
            things.length === 0 ? null : (
              <View key={title} style={styles.rest}>
                <MobileNativeChatSheetNote>{title}</MobileNativeChatSheetNote>
                <ListGroup>
                  {things.map((item) => (
                    <ListRow key={item.index} {...told(item)} />
                  ))}
                </ListGroup>
              </View>
            )
          )}
          <MobileNativeChatSheetNote>
            {t('chat.botCards.importPlan.neverCopied', 'Keys and logins are never copied.')}
          </MobileNativeChatSheetNote>
        </MobileNativeChatSheetGroups>
      </MobileNativeChatDetailsSheet>
    </>
  )
}

/** A thing's row says all of it: this is the only place its reason is. */
const told = ({ what, to, why }: BotImportPlan['items'][number]) => ({
  title: what,
  wrapTitle: true,
  subtitle: [to ? `→ ${to}` : null, why].filter(Boolean).join('. '),
  subtitleLines: 20
})

/** More things than this and the card says how many. */
const NAMED = 3

const stylesSheet = themedStyleSheet(() => ({
  rest: { gap: spacing.xs }
}))
