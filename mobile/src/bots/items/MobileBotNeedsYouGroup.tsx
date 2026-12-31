// The Items tab's Needs you group on the phone: approvals, then requests for access and for the bot's soul or
// memory, then questions (chats, workers, the items the bot set to Needs you), then one row for every connector sign-in. Each is
// a card: what it is about, what it asks, its age and the answers the phone can give. An answered one is a line
// with Undo in its place until it goes. Five rows, then Show N more; approvals never fold. A tap opens where
// the ask was made; a row the phone can't reach is dimmed.
import { useRef, useState, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import { CONNECTOR_SOURCE_NAMES } from '../../../../src/shared/connectors/external-conversation-link'
import { accessRequestPerson } from '../../../../src/shared/bots/access/bot-access-request'
import { needsYouFold } from '../../../../src/shared/bots/needs-you/needs-you-fold'
import { botNeedsYouCount } from '../../../../src/shared/bots/needs-you/bot-now'
import type { BotItem } from '../../../../src/shared/bots/items/bot-items'
import { botItemStatusName } from '../../../../src/shared/bots/items/bot-item-status-name'
import { LIST_ROW_PADDING, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { MovingRows, useMovingRows, useTouchedList } from '../../components/list/moving-rows'
import { radii, spacing, type as textType } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileDictationStatusAnnouncement } from '../../dictation/MobileDictationStatusAnnouncement'
import { useMobileDictationSpeech } from '../../dictation/use-mobile-dictation-announcements'
import { MobileBotTextButton } from '../core/MobileBotTextButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  needsYouAskKey,
  needsYouAskWorker,
  needsYouItemKey,
  phoneAskRests,
  type PhoneAsk
} from './phone-needs-you-asks'
import type { ToastContent } from '../../components/feedback/toast-content'
import {
  useHeldNeedsYouLines,
  useNeedsYouUnanswered,
  type HeldNeedsYouLine
} from './needs-you-held-answers'
import {
  AccessAnswers,
  ItemAskAnswers,
  useItemTakesAnswers,
  useNeedsYouAnswer
} from './MobileBotNeedsYouAnswers'
import { MobileBotNeedsYouCard } from './MobileBotNeedsYouCard'
import { MobileBotNeedsYouAskRow, type PhoneAskOwner } from './MobileBotNeedsYouAskRow'
import type { WorkerApprovalScope } from './worker-approval-stream-store'
import { VisibleWorkerApprovals } from './MobileBotWorkerApprovalAnswers'
import type { PhoneConnectorNeed } from '../connectors/phone-connector-needs'
import type { ConnectorAccessRequest } from '../../../../src/shared/connector-bot-access-contract'
import type { PairedServerAskCard } from '../../../../src/shared/rpc-contract/paired-server-asks-params'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { pairedServerAskRowText } from '../../session/native-chat/input/prompts/paired-server-ask-prompt'
import { MobileBotRowAge } from './MobileBotItemRow'
import { MobileBotWishCard } from '../wishes/MobileBotWishCard'

type Row = {
  key: string
  approval: boolean
  ask?: PhoneAsk
  item?: BotItem
  line?: HeldNeedsYouLine
}

/** What was answered here, in its card's place while it can be taken back. */
function AnsweredRow({ line }: { line: HeldNeedsYouLine }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.answered}>
      <Text style={styles.answeredText} numberOfLines={1}>
        {line.says}
      </Text>
      <MobileBotTextButton
        accent
        label={t('bots.access.undo', 'Undo')}
        accessibilityLabel={t('bots.needs.actionFor', '{{action}}: {{title}}', {
          action: t('bots.access.undo', 'Undo'),
          title: line.says
        })}
        onPress={line.undo}
      />
    </View>
  )
}

/** Someone asked for access: a tap opens the decision, as the desktop's Review does. */
function AccessAskRow({
  request,
  now,
  disabled,
  onOpen,
  ...answers
}: {
  request: ConnectorAccessRequest
  now: number
  disabled: boolean
  onOpen: () => void
} & Pick<Parameters<typeof AccessAnswers>[0], 'answer' | 'decline'>) {
  const t = useMobileTranslation()
  const title = t('bots.needs.access', '{{person}} asked for access', {
    person: accessRequestPerson(request)
  })
  return (
    <MobileBotNeedsYouCard
      context={[CONNECTOR_SOURCE_NAMES[request.source], request.workspaceName]
        .filter(Boolean)
        .join(' · ')}
      lead={title}
      trailing={<MobileBotRowAge at={request.createdAt} now={now} />}
      disabled={disabled}
      accessibilityLabel={t('bots.needs.actionFor', '{{action}}: {{title}}', {
        action: t('bots.accessRequest.review', 'Review'),
        title
      })}
      onPress={onOpen}
    >
      <AccessAnswers {...{ request, title, disabled, ...answers }} onReview={onOpen} />
    </MobileBotNeedsYouCard>
  )
}

/** A paired server's agents waiting on the owner: a tap opens the Home chat, where its prompt
 *  waits, as the desktop's Open does. */
function PairedAskRow({
  ask,
  card,
  botName,
  now,
  disabled,
  onOpen
}: {
  ask: PhoneAsk
  card: PairedServerAskCard
  botName: string
  now: number
  disabled: boolean
  onOpen: (() => void) | null
}) {
  const t = useMobileTranslation()
  const { title, subtitle } = pairedServerAskRowText(card, ask.title, botName, t)
  return (
    <MobileBotNeedsYouCard
      context={subtitle}
      lead={title}
      trailing={ask.at !== null ? <MobileBotRowAge at={ask.at} now={now} /> : undefined}
      disabled={disabled}
      unreachable={!onOpen}
      accessibilityLabel={t('bots.needs.actionFor', '{{action}}: {{title}}', {
        action: t('bots.needs.open', 'Open'),
        title
      })}
      onPress={onOpen ?? undefined}
    />
  )
}

/** Every connector to sign in to or fix, as one row: one names itself and opens its page; several are
 *  counted and open Connectors, which lists them. */
function ConnectorsAskRow({
  needs,
  disabled,
  onOpen
}: {
  needs: readonly PhoneConnectorNeed[]
  disabled: boolean
  onOpen: () => void
}) {
  const t = useMobileTranslation()
  const [only] = needs
  const several = needs.length > 1
  const title = several
    ? t('bots.needs.signInApps', 'Sign in to {{count}} apps', { count: needs.length })
    : only.title
  return (
    <MobileBotNeedsYouCard
      context={
        several
          ? [...new Set(needs.map((need) => need.service))].join(
              t('bots.needs.listSeparator', ', ')
            )
          : only.need
      }
      lead={title}
      disabled={disabled}
      accessibilityLabel={t('bots.needs.fixConnector', 'Open {{name}}', { name: title })}
      onPress={onOpen}
    />
  )
}

export function MobileBotNeedsYouGroup({
  botName,
  asks,
  items,
  now,
  disabled,
  renderItem,
  onOpenAsk,
  onDeclineAccess,
  ownerOf,
  workerApprovals,
  client,
  hostName,
  showToast
}: {
  botName: string
  /** Shown with requests first and the connectors' row last. */
  asks: readonly PhoneAsk[]
  workerApprovals: WorkerApprovalScope
  /** In a group's list: the member each ask is from, named under its title. */
  ownerOf?: (ask: PhoneAsk) => PhoneAskOwner | undefined
  items: readonly BotItem[]
  now: number
  /** Offline or the read failed: rows stay, taps wait. */
  disabled: boolean
  /** `answers`: the item's answers on its card, given what its Other… opens; absent when a tap only
   *  opens it. */
  renderItem: (item: BotItem, answers?: (open: () => void) => ReactNode) => ReactNode
  onOpenAsk: (ask: PhoneAsk) => void
  /** Declines an access request; resolves whether the host took it. */
  onDeclineAccess?: (request: ConnectorAccessRequest) => Promise<boolean>
  /** The host's client, which the rows' answers and a chat's Skip go through. */
  client: RpcClient | null
  hostName: string
  showToast: (toast: string | ToastContent) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [folded, setFolded] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const list = useTouchedList()
  const height = useRef<number | null>(null)
  const first = (ask: PhoneAsk) => ask.open !== null && ('access' in ask.open || 'wish' in ask.open)
  const last = (ask: PhoneAsk) => ask.open !== null && 'connectors' in ask.open
  const lines = useHeldNeedsYouLines()
  const waitingAsks = new Set(useNeedsYouUnanswered(asks, needsYouAskKey, needsYouAskWorker))
  const waitingItems = new Set(useNeedsYouUnanswered(items, needsYouItemKey))
  const counted = [...waitingAsks].filter((ask) => !phoneAskRests(ask)).length
  const count = botNeedsYouCount(counted, waitingItems.size)
  const { say, liveText } = useMobileDictationSpeech()
  const answer = useNeedsYouAnswer(say)
  const takesAnswers = useItemTakesAnswers()
  const withLines = (key: string, waits: boolean, row: Row): Row[] => [
    ...(lines.get(key) ?? []).map((line) => ({
      key: `answered:${line.id}`,
      approval: row.approval,
      line
    })),
    ...(waits ? [row] : [])
  ]
  const askRows = (ask: PhoneAsk): Row[] =>
    withLines(needsYouAskKey(ask), waitingAsks.has(ask), {
      key: ask.key,
      approval: ask.approval,
      ask
    })
  // Items are questions too: after the chats' asks, before sign-ins.
  const rows: Row[] = [
    ...asks.filter(first).flatMap(askRows),
    ...asks.filter((ask) => !first(ask) && !last(ask)).flatMap(askRows),
    ...items.flatMap((item) =>
      withLines(needsYouItemKey(item), waitingItems.has(item), {
        key: `item:${item.uid}`,
        approval: false,
        item
      })
    ),
    ...asks.filter(last).flatMap(askRows)
  ]
  const fold = needsYouFold(rows, { expanded, focusedKey: null, showAll: disabled })
  const shown = new Set(fold.visible)
  const drawRow = (row: Row): ReactNode =>
    row.line ? (
      <AnsweredRow line={row.line} />
    ) : row.ask?.open && 'wish' in row.ask.open ? (
      <MobileBotWishCard
        wish={row.ask.open.wish}
        reread={row.ask.open.reread}
        botName={botName}
        now={now}
        disabled={disabled}
        client={client}
        answer={answer(needsYouAskKey(row.ask))}
      />
    ) : row.ask?.open && 'connectors' in row.ask.open ? (
      <ConnectorsAskRow
        needs={row.ask.open.connectors}
        disabled={disabled}
        onOpen={() => onOpenAsk(row.ask!)}
      />
    ) : row.ask?.open && 'pairedAsk' in row.ask.open ? (
      <PairedAskRow
        ask={row.ask}
        card={row.ask.open.pairedAsk.card}
        botName={botName}
        now={now}
        disabled={disabled}
        onOpen={row.ask.open.pairedAsk.home ? () => onOpenAsk(row.ask!) : null}
      />
    ) : row.ask?.open && 'access' in row.ask.open ? (
      <AccessAskRow
        request={row.ask.open.access}
        now={now}
        disabled={disabled}
        onOpen={() => onOpenAsk(row.ask!)}
        answer={answer(needsYouAskKey(row.ask))}
        decline={onDeclineAccess}
      />
    ) : row.ask ? (
      <MobileBotNeedsYouAskRow
        ask={row.ask}
        ownerOf={ownerOf}
        now={now}
        client={client}
        disabled={disabled}
        onOpenAsk={onOpenAsk}
        onSkipFailed={showToast}
        answerFor={answer}
      />
    ) : (
      renderItem(
        row.item!,
        takesAnswers(row.item!)
          ? (onOpen) => (
              <ItemAskAnswers
                item={row.item!}
                answer={answer(needsYouItemKey(row.item!))}
                {...{ onOpen, client, hostName, disabled }}
              />
            )
          : undefined
      )
    )
  // One card per ask: under a hairline alone, one ask's answers read as the next one's.
  const cardRows = [
    ...fold.ordered
      .filter((row) => shown.has(row.key))
      .map((row) => (
        <View key={row.key} style={styles.card}>
          {drawRow(row)}
        </View>
      )),
    fold.hidden > 0 ? (
      <View key="more" style={styles.card}>
        <ListRow
          title={t('bots.items.group.showMore', 'Show {{count}} more', { count: fold.hidden })}
          leading={<View />}
          onPress={() => setExpanded(true)}
        />
      </View>
    ) : null
  ]
  const cards = useMovingRows(cardRows, { guarded: !folded })
  return (
    <>
      <MobileDictationStatusAnnouncement liveText={liveText} />
      <SectionHeader
        title={botItemStatusName('needs_you', t)}
        count={count || undefined}
        accessibilityLabel={`${botItemStatusName('needs_you', t)} ${count}`}
        variant="prominent"
        expanded={!folded}
        onToggle={() => setFolded(!folded)}
      />
      {folded || disabled ? null : (
        <VisibleWorkerApprovals rows={rows} shown={shown} scope={workerApprovals} />
      )}
      <MovingRows taps>
        {folded ? null : (
          <View
            key="cards"
            style={styles.cards}
            onLayout={({ nativeEvent: { layout } }) => {
              if (height.current !== null && height.current !== layout.height) {
                list?.resized()
              }
              height.current = layout.height
            }}
          >
            {cards}
          </View>
        )}
      </MovingRows>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Each card carries the gap below it, so one that closes takes it along.
  cards: { marginBottom: -spacing.sm },
  card: {
    marginBottom: spacing.sm,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup,
    overflow: 'hidden'
  },
  answered: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 44,
    paddingLeft: LIST_ROW_PADDING,
    paddingRight: spacing.sm
  },
  answeredText: { ...textType.chatRow, flex: 1, color: colors.textSecondary }
}))
