// The Items tab's Needs you group on the phone: approvals, then questions (chats, workers, the items
// the bot set to Needs you), then access requests, then one row for every connector sign-in. Each row
// is a glyph, a title, one line, its age and the answers the phone can give. Five rows, then Show N more;
// approvals never fold. A tap opens where the ask was made; a row the phone can't reach is dimmed.
import { Fragment, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { KeyRound, Shield, UserPlus } from 'lucide-react-native'
import { CONNECTOR_SOURCE_NAMES } from '../../../../src/shared/connectors/external-conversation-link'
import { accessRequestPerson } from '../../../../src/shared/bots/bot-access-request'
import { needsYouFold } from '../../../../src/shared/bots/needs-you-fold'
import { botNeedsYouCount } from '../../../../src/shared/bots/bot-now'
import type { BotItem } from '../../../../src/shared/bots/bot-items'
import { botItemStatusName } from '../../../../src/shared/bots/bot-item-status-name'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { needsYouAskKey, needsYouItemKey, type PhoneAsk } from './phone-needs-you-asks'
import type { ToastContent } from '../../components/feedback/toast-content'
import { useNeedsYouUnanswered } from './needs-you-held-answers'
import { AccessAnswers, ItemAskAnswers, useNeedsYouAnswer } from './MobileBotNeedsYouAnswers'
import { MobileBotNeedsYouAskRow, type PhoneAskOwner } from './MobileBotNeedsYouAskRow'
import type { WorkerApprovalScope } from './worker-approval-stream-store'
import { VisibleWorkerApprovals } from './MobileBotWorkerApprovalAnswers'
import type { PhoneConnectorNeed } from '../connectors/phone-connector-needs'
import type { ConnectorAccessRequest } from '../../../../src/shared/connector-bot-access-contract'
import type { PairedServerAskCard } from '../../../../src/shared/rpc-contract/paired-server-asks-params'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { pairedServerAskRowText } from '../../session/native-chat/input/prompts/paired-server-ask-prompt'
import { MobileBotRowAge } from './MobileBotItemRow'

export type { PhoneAskOwner }

type Row = { key: string; approval: boolean; ask?: PhoneAsk; item?: BotItem }

const NEED_GLYPH = { size: 17, strokeWidth: 2.1 } as const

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
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const title = t('bots.needs.access', '{{person}} asked for access', {
    person: accessRequestPerson(request)
  })
  const row = (
    <ListRow
      title={title}
      emphasis="content"
      subtitle={[CONNECTOR_SOURCE_NAMES[request.source], request.workspaceName]
        .filter(Boolean)
        .join(' · ')}
      subtitleLines={1}
      leading={<UserPlus {...NEED_GLYPH} color={colors.agentQuestion} />}
      accessory={<MobileBotRowAge at={request.createdAt} now={now} />}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={t('bots.needs.actionFor', '{{action}}: {{title}}', {
        action: t('bots.accessRequest.review', 'Review'),
        title
      })}
      onPress={onOpen}
    />
  )
  return (
    <View>
      {row}
      <AccessAnswers {...{ request, title, disabled, ...answers }} onReview={onOpen} />
    </View>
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
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { title, subtitle } = pairedServerAskRowText(card, ask.title, botName, t)
  return (
    <ListRow
      title={title}
      emphasis="content"
      subtitle={subtitle}
      subtitleLines={1}
      leading={<Shield {...NEED_GLYPH} color={colors.agentQuestion} />}
      accessory={ask.at !== null ? <MobileBotRowAge at={ask.at} now={now} /> : undefined}
      disabled={disabled || !onOpen}
      accessibilityRole="button"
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
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [only] = needs
  const several = needs.length > 1
  const title = several
    ? t('bots.needs.signInApps', 'Sign in to {{count}} apps', { count: needs.length })
    : only.title
  return (
    <ListRow
      title={title}
      emphasis="content"
      subtitle={
        several
          ? [...new Set(needs.map((need) => need.service))].join(
              t('bots.needs.listSeparator', ', ')
            )
          : only.need
      }
      subtitleLines={1}
      leading={<KeyRound {...NEED_GLYPH} color={colors.agentQuestion} />}
      disabled={disabled}
      accessibilityRole="button"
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
  askDisabled,
  renderItem,
  onOpenAsk,
  onDeclineAccess,
  ownerOf,
  workerApprovals,
  client,
  clientOf,
  clientOfItem,
  hostName,
  hostNameOfItem,
  showToast,
  wrapAskRow
}: {
  botName: string
  /** Approvals and questions first; access requests and the connectors' row last. */
  asks: readonly PhoneAsk[]
  workerApprovals: WorkerApprovalScope
  /** In a group's list: the member each ask is from, named under its title. */
  ownerOf?: (ask: PhoneAsk) => PhoneAskOwner | undefined
  items: readonly BotItem[]
  now: number
  /** Offline or the read failed: rows stay, taps wait. */
  disabled: boolean
  /** One ask's host failed while another is healthy. Falls back to `disabled`. */
  askDisabled?: (ask: PhoneAsk) => boolean
  /** `answers`: the item's answers under its row, given what its Other… opens. */
  renderItem: (item: BotItem, answers: (open: () => void) => ReactNode) => ReactNode
  onOpenAsk: (ask: PhoneAsk) => void
  /** Declines an access request; resolves whether the host took it. */
  onDeclineAccess?: (request: ConnectorAccessRequest) => Promise<boolean>
  /** The host's client, which the rows' answers and a chat's Skip go through. */
  client: RpcClient | null
  /** The client that owns one ask, when a group lists asks from more than one host. */
  clientOf?: (ask: PhoneAsk) => RpcClient | null
  /** The client that owns one item, when a group lists items from more than one host. */
  clientOfItem?: (item: BotItem) => RpcClient | null
  hostName: string
  /** The computer name for one item, when a group lists more than one host. */
  hostNameOfItem?: (item: BotItem) => string
  showToast: (toast: string | ToastContent) => void
  /** Puts one ask's row under that host's gates. Skip reads them from context. */
  wrapAskRow?: (ask: PhoneAsk, row: ReactNode) => ReactNode
}) {
  const t = useMobileTranslation()
  const [folded, setFolded] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const last = (ask: PhoneAsk) =>
    ask.open !== null && ('access' in ask.open || 'connectors' in ask.open)
  const askRow = (ask: PhoneAsk): Row => ({ key: ask.key, approval: ask.approval, ask })
  // Answered asks already left `asks`.
  const unanswered = useNeedsYouUnanswered(items, needsYouItemKey)
  const answer = useNeedsYouAnswer(showToast)
  // Items are questions too: after the chats' asks, before access and sign-ins.
  const rows: Row[] = [
    ...asks.filter((ask) => !last(ask)).map(askRow),
    ...unanswered.map((item) => ({ key: `item:${item.uid}`, approval: false, item })),
    ...asks.filter(last).map(askRow)
  ]
  if (rows.length === 0) {
    return null
  }
  const fold = needsYouFold(rows, { expanded, focusedKey: null, showAll: disabled })
  const shown = new Set(fold.visible)
  const rowDisabled = (ask: PhoneAsk): boolean => askDisabled?.(ask) ?? disabled
  const askClient = (ask: PhoneAsk): RpcClient | null => (clientOf ? clientOf(ask) : client)
  return (
    <>
      <SectionHeader
        title={botItemStatusName('needs_you', t)}
        count={botNeedsYouCount(asks.length, unanswered.length)}
        accessibilityLabel={`${botItemStatusName('needs_you', t)} ${botNeedsYouCount(asks.length, unanswered.length)}`}
        variant="prominent"
        expanded={!folded}
        onToggle={() => setFolded(!folded)}
      />
      {folded || disabled ? null : (
        <VisibleWorkerApprovals
          rows={rows}
          shown={shown}
          scope={workerApprovals}
          clientOf={clientOf}
        />
      )}
      {folded ? null : (
        // One card per ask: under a hairline alone, one ask's answers read as the next one's.
        <ListGroup cards>
          {[
            ...fold.ordered
              .filter((row) => shown.has(row.key))
              .map((row) =>
                row.ask?.open && 'connectors' in row.ask.open ? (
                  <ConnectorsAskRow
                    key={row.key}
                    needs={row.ask.open.connectors}
                    disabled={rowDisabled(row.ask)}
                    onOpen={() => onOpenAsk(row.ask!)}
                  />
                ) : row.ask?.open && 'pairedAsk' in row.ask.open ? (
                  <PairedAskRow
                    key={row.key}
                    ask={row.ask}
                    card={row.ask.open.pairedAsk.card}
                    botName={botName}
                    now={now}
                    disabled={rowDisabled(row.ask)}
                    onOpen={row.ask.open.pairedAsk.home ? () => onOpenAsk(row.ask!) : null}
                  />
                ) : row.ask?.open && 'access' in row.ask.open ? (
                  <AccessAskRow
                    key={row.key}
                    request={row.ask.open.access}
                    now={now}
                    disabled={rowDisabled(row.ask)}
                    onOpen={() => onOpenAsk(row.ask!)}
                    answer={answer(needsYouAskKey(row.ask))}
                    decline={onDeclineAccess}
                  />
                ) : row.ask ? (
                  <Fragment key={row.key}>
                    {(wrapAskRow ?? ((_ask, rowNode) => rowNode))(
                      row.ask,
                      <MobileBotNeedsYouAskRow
                        ask={row.ask}
                        ownerOf={ownerOf}
                        now={now}
                        client={askClient(row.ask)}
                        disabled={rowDisabled(row.ask)}
                        onOpenAsk={onOpenAsk}
                        onSkipFailed={showToast}
                        answerFor={answer}
                      />
                    )}
                  </Fragment>
                ) : (
                  renderItem(row.item!, (onOpen) => (
                    <ItemAskAnswers
                      item={row.item!}
                      answer={answer(needsYouItemKey(row.item!))}
                      onOpen={onOpen}
                      client={clientOfItem ? clientOfItem(row.item!) : client}
                      hostName={hostNameOfItem ? hostNameOfItem(row.item!) : hostName}
                      disabled={disabled}
                    />
                  ))
                )
              ),
            ...(fold.hidden > 0
              ? [
                  <ListRow
                    key="more"
                    title={t('bots.items.group.showMore', 'Show {{count}} more', {
                      count: fold.hidden
                    })}
                    leading={<View />}
                    onPress={() => setExpanded(true)}
                  />
                ]
              : [])
          ]}
        </ListGroup>
      )}
    </>
  )
}
