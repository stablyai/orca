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
import type { BotActingTurn, BotActingTurnLookups } from '../access/bot-request-asker'
import { botRequestIdsOf } from '../turns/bot-turn-window'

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

const isHumanSlackMsg = (
  b: AgentJournalItemBody,
  p: CanonicalSlackExternalId,
  url: string
): boolean =>
  b.kind === 'message' &&
  !b.from &&
  b.origin === 'connector' &&
  !b.memorySource &&
  !b.automationRun &&
  !b.triggeredBy &&
  isHumanSlackAsker(b.asker, p, url) &&
  (b.carriedAskers ?? []).every((c) => isHumanSlackAsker(c, p, url))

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

/** Verifies direct human Slack creation in the creating bot's own dedicated thread or DM. */
export function verifyDirectSlackOrigin(i: DirectSlackOriginCheck): BotItemSlackOrigin | null {
  const { link, turn, newestWindow } = i
  if (
    !okId(i.accountId) ||
    !okId(i.hostId) ||
    !okId(i.botId) ||
    !okId(i.rootChatId) ||
    link?.source !== 'slack' ||
    link.muted ||
    link.bot?.kind !== 'bot' ||
    link.bot.botId !== i.botId
  ) {
    return null
  }
  const p = parseCanonicalSlackExternalId(link.externalId)
  const url = p ? canonicalSlackConversationUrl(p) : null
  const ok =
    p &&
    url &&
    slackThreadUrl(link.externalId) === url &&
    newestWindow.length > 0 &&
    turn.rootItemId !== null &&
    !turn.readBack &&
    !blockedTurn(turn) &&
    turn.originPlace?.source === 'slack' &&
    turn.originPlace.placeId === p.channelId &&
    turn.originPlace.url === url &&
    newestWindow.every((item) => isHumanSlackMsg(item.body, p, url))
  return ok
    ? {
        accountId: i.accountId!,
        hostId: i.hostId!,
        botId: i.botId,
        rootChatId: i.rootChatId,
        source: 'slack',
        externalId: link.externalId
      }
    : null
}

/** True when a `bots.items.set` ask turn is private, automated, relayed, app-authored, or foreign. */
export function isSuppressedSlackAskTurn(input: {
  origin: BotItemSlackOrigin
  turn: TurnShape
  newestWindow: readonly AgentJournalRenderItem[]
  requestIdsOf: BotActingTurnLookups['requestIdsOf']
}): boolean {
  const { origin, turn, newestWindow, requestIdsOf } = input
  const p = parseCanonicalSlackExternalId(origin.externalId)
  const url = p ? canonicalSlackConversationUrl(p) : null
  const op = turn.originPlace
  if (
    !p ||
    !url ||
    blockedTurn(turn) ||
    (op && (op.source !== 'slack' || op.placeId !== p.channelId || op.url !== url))
  ) {
    return true
  }
  let sawSlack = false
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
    if (!isHumanSlackMsg(body, p, url)) {
      return true
    }
    sawSlack = true
  }
  return newestWindow.length > 0 && !sawSlack && turn.rootItemId !== null && !turn.readBack
}
