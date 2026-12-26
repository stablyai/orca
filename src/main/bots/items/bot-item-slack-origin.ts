// Immutable Slack origin provenance: strict canonical ID parsing, direct human opener check,
// and ask-turn suppression.
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ConnectorItemAskTerminalReason } from '../../../shared/connector-item-ask-contract'
import type { ConnectorMessageAsker } from '../../../shared/connector-message-asker'
import type { ExternalConversationLink } from '../../../shared/connectors/external-conversation-link'
import { slackThreadUrl } from '../../../shared/connectors/slack-mirror-state'
import type {
  BotActingTurn,
  BotActingTurnLookups,
  BotWakingPlace
} from '../access/bot-request-asker'
import { botRequestIdsOf } from '../turns/bot-turn-window'
import type { BotItemChatOrigin } from './bot-item-chat-card-sql'

const SLACK_ID = /^[A-Z0-9]+$/
const SLACK_TS = /^\d+(?:\.\d+)?$/
const CHANNEL_KINDS = new Set(['channel', 'public_channel', 'private_channel'])

export type CanonicalSlackExternalId = {
  teamId: string
  channelId: string
  threadTs: string | null
  botUserId: string
  dm: boolean
}

export type BotItemSlackOrigin = {
  accountId: string
  hostId: string
  botId: string
  rootChatId: string
  source: 'slack'
  externalId: string
}

export type BotItemSlackIntentRecord = BotItemSlackOrigin & {
  itemUid: string
  cycle: number
  state: 'open' | 'terminal'
  desiredEvent: number
  revision: number
  terminalReason: ConnectorItemAskTerminalReason | null
  ackedRevision: number
  updatedAt: number
}

type TurnShape = Partial<BotActingTurn> &
  Pick<BotActingTurn, 'rootItemId' | 'actingOnRequestId' | 'requestIds'>

export type DirectSlackOriginCheck = {
  accountId: string | null
  hostId: string | null
  botId: string
  rootChatId: string
  link: Pick<ExternalConversationLink, 'source' | 'externalId' | 'bot' | 'muted'> | null | undefined
  turn: TurnShape
  newestWindow: readonly AgentJournalRenderItem[]
}

/** Strict parser for dedicated Slack bot conversation IDs (`T:C:ts:U`, `T:G:ts:U`, `T:D:D:U`, `T:D:ts:U`). */
export function parseCanonicalSlackExternalId(externalId: string): CanonicalSlackExternalId | null {
  const parts = externalId && externalId.length <= 128 ? externalId.split(':') : []
  const [teamId = '', channelId = '', third = '', botUserId = ''] = parts
  if (
    parts.length !== 4 ||
    !SLACK_ID.test(teamId) ||
    !SLACK_ID.test(channelId) ||
    !SLACK_ID.test(botUserId)
  ) {
    return null
  }
  if (channelId.startsWith('D')) {
    const threadTs = third === channelId ? null : SLACK_TS.test(third) ? third : undefined
    return threadTs === undefined ? null : { teamId, channelId, threadTs, botUserId, dm: true }
  }
  return (channelId.startsWith('C') || channelId.startsWith('G')) && SLACK_TS.test(third)
    ? { teamId, channelId, threadTs: third, botUserId, dm: false }
    : null
}

export const canonicalSlackConversationUrl = (p: CanonicalSlackExternalId): string =>
  `https://app.slack.com/client/${p.teamId}/${p.channelId}${p.threadTs ? `/thread/${p.channelId}-${p.threadTs}` : ''}`

const okId = (v: unknown): string | null =>
  typeof v === 'string' && v.length > 0 && v.length <= 128 ? v : null

const getField = (o: object, k: string): unknown => (k in o ? Reflect.get(o, k) : undefined)

/** Validates a stored `made.data.slackOrigin`; returns null for legacy URL-only or malformed rows. */
export function parseBotItemSlackOrigin(v: unknown): BotItemSlackOrigin | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    return null
  }
  const [accountId, hostId, botId, rootChatId, externalId] = [
    'accountId',
    'hostId',
    'botId',
    'rootChatId',
    'externalId'
  ].map((k) => okId(getField(v, k)))
  return accountId &&
    hostId &&
    botId &&
    rootChatId &&
    getField(v, 'source') === 'slack' &&
    externalId &&
    parseCanonicalSlackExternalId(externalId)
    ? { accountId, hostId, botId, rootChatId, source: 'slack', externalId }
    : null
}

const isHumanSlackAsker = (
  a: ConnectorMessageAsker | null | undefined,
  p: CanonicalSlackExternalId,
  url: string
): boolean =>
  Boolean(
    a?.source === 'slack' &&
    !a.app &&
    !a.via &&
    (a.role === 'owner' || a.role === 'member') &&
    a.place.id === p.channelId &&
    a.url === url &&
    (p.dm ? a.place.kind === 'direct_message' : CHANNEL_KINDS.has(a.place.kind))
  )

/** What counts as this conversation: a person's message in it, and a turn's place. */
type OriginPlace = {
  asked: (asker: ConnectorMessageAsker | null | undefined) => boolean
  at: (place: BotWakingPlace) => boolean
}

function originPlaceOf(source: string, externalId: string): OriginPlace | null {
  if (source !== 'slack') {
    // A local app's message carries no link; the chat it arrived in answers one conversation only.
    return source === 'lark' || source === 'telegram'
      ? {
          asked: (a) => a?.source === source && !a.app && !a.via,
          at: (place) => place.source === source
        }
      : null
  }
  const p = parseCanonicalSlackExternalId(externalId)
  const url = p && canonicalSlackConversationUrl(p)
  return p && url
    ? {
        asked: (asker) => isHumanSlackAsker(asker, p, url),
        at: (place) =>
          place.source === 'slack' && place.placeId === p.channelId && place.url === url
      }
    : null
}

const isHumanMsg = (b: AgentJournalItemBody, place: OriginPlace): boolean =>
  b.kind === 'message' &&
  !b.from &&
  b.origin === 'connector' &&
  !b.memorySource &&
  !b.automationRun &&
  !b.triggeredBy &&
  place.asked(b.asker) &&
  (b.carriedAskers ?? []).every(place.asked)

const blockedTurn = (t: TurnShape): boolean =>
  Boolean(
    t.actingOnRequestId ||
    t.requestIds.length ||
    t.automationRun ||
    t.origin ||
    t.triggeredBy ||
    t.typedByOwner ||
    t.typedByAnother
  )

/** Whether a person asked for this turn directly, in the assistant's own conversation. */
function startedByPerson({
  botId,
  link,
  turn,
  newestWindow
}: Omit<DirectSlackOriginCheck, 'accountId' | 'hostId'>): boolean {
  const place = link && originPlaceOf(link.source, link.externalId)
  return Boolean(
    place &&
    !link.muted &&
    link.bot?.kind === 'bot' &&
    link.bot.botId === botId &&
    newestWindow.length > 0 &&
    turn.rootItemId !== null &&
    !turn.readBack &&
    !blockedTurn(turn) &&
    turn.originPlace &&
    place.at(turn.originPlace) &&
    newestWindow.every((item) => isHumanMsg(item.body, place))
  )
}

/** Verifies direct human Slack creation in the creating bot's own dedicated thread or DM. */
export function verifyDirectSlackOrigin(i: DirectSlackOriginCheck): BotItemSlackOrigin | null {
  const { accountId, hostId, botId, rootChatId, link } = i
  return okId(accountId) &&
    okId(hostId) &&
    okId(botId) &&
    okId(rootChatId) &&
    link?.source === 'slack' &&
    slackThreadUrl(link.externalId) &&
    startedByPerson(i)
    ? {
        accountId: accountId!,
        hostId: hostId!,
        botId,
        rootChatId,
        source: 'slack',
        externalId: link.externalId
      }
    : null
}

/** The same check for a Feishu / Lark or Telegram chat. */
export function verifyDirectChatOrigin(
  i: Omit<DirectSlackOriginCheck, 'accountId' | 'hostId'>
): BotItemChatOrigin | null {
  const { botId, rootChatId, link } = i
  return (link?.source === 'lark' || link?.source === 'telegram') && startedByPerson(i)
    ? { source: link.source, externalId: link.externalId, botId, rootChatId }
    : null
}

/** True when a `bots.items.set` ask turn is private, automated, relayed, app-authored, or foreign. */
export function isSuppressedSlackAskTurn(input: {
  origin: Pick<BotItemSlackOrigin | BotItemChatOrigin, 'source' | 'externalId'>
  turn: TurnShape
  newestWindow: readonly AgentJournalRenderItem[]
  requestIdsOf: BotActingTurnLookups['requestIdsOf']
}): boolean {
  const { origin, turn, newestWindow, requestIdsOf } = input
  const place = originPlaceOf(origin.source, origin.externalId)
  if (!place || blockedTurn(turn) || (turn.originPlace && !place.at(turn.originPlace))) {
    return true
  }
  let sawPerson = false
  for (const { body } of newestWindow) {
    if (body.kind !== 'message') {
      continue
    }
    if (body.from) {
      if (botRequestIdsOf(body, requestIdsOf).length > 0) {
        return true
      }
      continue
    }
    if (!isHumanMsg(body, place)) {
      return true
    }
    sawPerson = true
  }
  return newestWindow.length > 0 && !sawPerson && turn.rootItemId !== null && !turn.readBack
}
