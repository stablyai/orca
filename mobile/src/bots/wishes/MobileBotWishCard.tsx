// A request for the bot's soul or memory in Needs you: who asks and for what, the change, then its answers.
import { Fragment, useMemo, useState } from 'react'
import { Text, View } from 'react-native'
import type { BotWishPage } from '../../../../src/shared/bots/wishes/bot-wish'
import {
  botWishCard,
  botWishFileName,
  botWishListTitle,
  botWishRests,
  type BotWishAnswer
} from '../../../../src/shared/bots/wishes/bot-wish-card'
import {
  botWishTextChangeRows,
  type BotWishTextChangeLine
} from '../../../../src/shared/bots/wishes/bot-wish-text-change'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { stylesSheet as markdownStylesSheet } from '../../components/markdown/mobile-markdown-styles'
import { TextInputModal } from '../../components/sheets/TextInputModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { MobileBotRowAge } from '../items/MobileBotItemRow'
import { MobileBotNeedsYouCard } from '../items/MobileBotNeedsYouCard'
import {
  NeedsYouAnswerRows,
  NeedsYouDetailsRow,
  sent,
  somethingWrong
} from '../items/MobileBotNeedsYouChoices'
import type { NeedsYouAnswer } from '../items/needs-you-held-answers'
import { answerBotWish } from './bot-wish-operations'

const CLOSED_LINES = 4
// A longer line is cut until opened.
const CLOSED_LETTERS = 240
const isLong = ({ parts }: BotWishTextChangeLine) =>
  parts.reduce((letters, { text }) => letters + text.length, 0) > CLOSED_LETTERS
const GAP: BotWishTextChangeLine = { changed: false, parts: [{ kind: 'same', text: '…' }] }
const removes = ({ parts }: BotWishTextChangeLine) => parts.some(({ kind }) => kind === 'old')

/** The lines beside a change; past four, those from the first change on, and where they take nothing out but
 *  a later one does, that one last. */
function closedLines(lines: readonly BotWishTextChangeLine[]): readonly BotWishTextChangeLine[] {
  const rows = botWishTextChangeRows(lines)
  const near = rows.flatMap((row, index) =>
    !('hidden' in row) ? [row] : index > 0 && index < rows.length - 1 ? [GAP] : []
  )
  if (near.length <= CLOSED_LINES) {
    return near
  }
  const from = near.slice(near.findIndex(({ changed }) => changed))
  const shown = from.slice(0, CLOSED_LINES)
  const gone = shown.some(removes) ? undefined : from.find(removes)
  const closed = gone ? [...shown.slice(0, -1), GAP, gone] : shown
  return (from.at(-1) === closed.at(-1) ? closed : [...closed, GAP]).filter(
    (line, index, all) => line !== GAP || all[index - 1] !== GAP
  )
}

/** Without its colors: what a changed line was, then what it becomes. */
function readAloud(
  { changed, parts }: BotWishTextChangeLine,
  t: ReturnType<typeof useMobileTranslation>
): string | undefined {
  const without = (gone: 'old' | 'new') => {
    const left = parts.filter(({ kind }) => kind !== gone)
    return left.length > 0
      ? left.map(({ text }) => text).join('') || t('bots.wish.emptyLine', 'an empty line')
      : null
  }
  const [before, after] = [without('new'), without('old')]
  if (!changed) {
    return undefined
  }
  return [
    before && t('bots.wish.before', 'Before: {{text}}', { text: before }),
    after && t('bots.wish.after', 'After: {{text}}', { text: after })
  ]
    .filter(Boolean)
    .join(' ')
}

const capitalized = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1)

export function MobileBotWishCard({
  wish,
  reread,
  botName,
  now,
  disabled,
  client,
  answer
}: {
  wish: BotWishPage
  reread: () => void
  botName: string
  now: number
  disabled: boolean
  client: RpcClient | null
  answer: NeedsYouAnswer
}) {
  const styles = useThemedStyles(stylesSheet)
  const markdown = useThemedStyles(markdownStylesSheet)
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const [writing, setWriting] = useState(false)
  const card = useMemo(() => botWishCard(wish, botName, t), [wish, botName, t])
  const texts = useMemo(
    () => card.texts.map((text) => ({ ...text, closed: closedLines(text.lines) })),
    [card]
  )
  const rests = botWishRests(wish)
  const { askedBy, status, fit, today } = wish
  const title = capitalized(wish.title)
  const about = today || rests ? botWishListTitle(wish, t) : botWishFileName(wish.file, t)
  const context =
    status === 'told'
      ? t('bots.wish.working', '{{name}} is working on it', { name: botName })
      : status === 'saving'
        ? t('bots.wish.saving', 'Orca can’t tell yet if this was saved')
        : askedBy
          ? t('bots.wish.about', '{{what}}, asked for by {{name}}', { what: about, name: askedBy })
          : about
  const lead = today && !rests ? (card.question ?? title) : title
  const send = (says: string, picked: BotWishAnswer | { words: string }) =>
    answer(sent(t, says), async () => {
      if (!client) {
        return somethingWrong(t)
      }
      try {
        await answerBotWish(client, wish, picked)
      } catch (error) {
        // Refused, its text or its answer is a newer one.
        reread()
        throw error
      }
      return null
    })
  // At rest it is one line until opened: the next step is somebody else's.
  const shown = !rests || open
  const hasMore =
    rests ||
    texts.some(
      ({ lines, closed }) =>
        closed.length < lines.length || closed.includes(GAP) || closed.some(isLong)
    )
  return (
    <MobileBotNeedsYouCard
      context={context}
      lead={lead}
      trailing={<MobileBotRowAge at={wish.createdAt} now={now} />}
      disabled={disabled}
      accessibilityLabel={`${lead}, ${context}`}
      onPress={undefined}
    >
      <View style={styles.context}>
        {shown && fit !== 'fits' && !today ? (
          <Text style={styles.text}>{card.sentence}</Text>
        ) : null}
        {shown && texts.length > 0 ? (
          <View style={[markdown.codeBlock, styles.change]}>
            {texts.map(({ caption, lines, closed }) => (
              <View key={caption}>
                {texts.length > 1 ? <Text style={styles.caption}>{caption}</Text> : null}
                {(open ? lines : closed).map((whole, line) => (
                  <Text
                    key={line}
                    style={styles.text}
                    accessibilityLabel={readAloud(whole, t)}
                    {...(!open && isLong(whole) ? { numberOfLines: 6 } : {})}
                  >
                    {whole.parts.map(({ kind, text }, part) => (
                      <Fragment key={part}>
                        {/* The words that go and those that come stand apart; an empty line shows as one. */}
                        {kind === 'new' && whole.parts[part - 1]?.kind === 'old' ? ' ' : ''}
                        <Text style={styles[kind]}>{text || (kind === 'same' ? '' : '↵')}</Text>
                      </Fragment>
                    ))}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        ) : null}
        {hasMore ? <NeedsYouDetailsRow expanded={open} onToggle={() => setOpen(!open)} /> : null}
      </View>
      {shown && card.answers.length > 0 ? (
        <NeedsYouAnswerRows
          choices={card.answers.map((choice) => ({
            ...choice,
            key: choice.answer,
            onPress: () => send(choice.label, choice.answer)
          }))}
          onOpen={() => setWriting(true)}
          title={title}
          disabled={disabled}
        />
      ) : null}
      <TextInputModal
        visible={writing}
        submitBlocked={disabled}
        title={t('bots.wish.write', 'Answer {{name}}', { name: botName })}
        subtitle={title}
        submitLabel={t('bots.sendTask.send', 'Send')}
        onCancel={() => setWriting(false)}
        onSubmit={(words) => {
          setWriting(false)
          send(words, { words })
        }}
      />
    </MobileBotNeedsYouCard>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  context: { gap: spacing.sm, paddingHorizontal: LIST_ROW_PADDING, paddingBottom: spacing.md },
  change: { marginVertical: 0, paddingHorizontal: 14, paddingVertical: 12, gap: spacing.md },
  caption: { ...type.footnote, color: colors.textMuted },
  text: { ...type.chatRow, color: colors.textPrimary },
  same: {},
  old: { color: colors.diffDeletedSign, textDecorationLine: 'line-through' },
  new: { color: colors.diffAddedSign, textDecorationLine: 'underline' }
}))
