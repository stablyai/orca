// Direct (non-cloud) transport contract and helpers for mirroring Orca-typed desktop messages into local IM threads.
import { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../shared/bot-types'
import {
  cloudConversation,
  type ConnectorAsker
} from '../../shared/connectors/connector-cloud-contract'
import type { SlackMirrorStatus } from '../../shared/connectors/connector-slack-mirror-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { isLarkOwnerDmMirrorLink } from '../../shared/connectors/conversation-mirror-presentation'
import { slackMirrorAvailable } from '../../shared/connectors/slack-mirror-state'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import {
  postSlackMirrorMessage,
  type SlackMirrorCall,
  type SlackMirrorCloud
} from './slack-mirror-cloud'
import type { ConversationTurnEnd } from './slack-mirror-held'
import { SlackMirror } from './slack-mirror'

export type ConversationMirrorPostResult = {
  ok: boolean
  error?: string | null
  status?: number | null
}

export type ConversationMirrorTransport = {
  available: (link: ExternalConversationLink) => boolean
  defaultOn: (link: ExternalConversationLink, asker: ConnectorAsker) => boolean
  status: (link: ExternalConversationLink) => Promise<SlackMirrorStatus | null>
  post: (
    link: ExternalConversationLink,
    clientMessageId: string,
    body: AgentJournalMessageItem,
    signal: AbortSignal
  ) => Promise<ConversationMirrorPostResult>
}

export type ExternalConversationsMirrorRuntime = {
  getConnectorCloud?: () => (SlackMirrorCloud & { orcaAccountName(): string }) | null
  larkHost?: { mirror?: ConversationMirrorTransport } | null
}

export function clientMessageIdOf(itemId: string): string | null {
  const identity = parseAgentJournalItemKey(itemId)
  return identity?.provider === 'orca' && 'clientMessageId' in identity
    ? identity.clientMessageId
    : null
}

export async function nullIfThrown<T>(run: () => Promise<T>): Promise<T | null> {
  try {
    return await run()
  } catch (error) {
    console.warn('[connectors] a Slack mirror post threw', error)
    return null
  }
}

export function resolveDirectMirrorTransport(
  link: ExternalConversationLink,
  accepts: ((link: ExternalConversationLink) => boolean) | undefined,
  getTransport: (() => ConversationMirrorTransport | null) | undefined
): ConversationMirrorTransport | null {
  if (slackMirrorAvailable(link) || !accepts?.(link)) {
    return null
  }
  const transport = getTransport?.() ?? null
  return transport?.available(link) ? transport : null
}

/** Dispatches a mirrored desktop message to either a direct connector transport or Slack Cloud. */
export async function sendMirrorPost(params: {
  link: ExternalConversationLink
  direct: ConversationMirrorTransport | null
  cloud: SlackMirrorCloud | null
  caller: (cloud: SlackMirrorCloud, botId: string) => SlackMirrorCall
  clientMessageId: string
  body: AgentJournalMessageItem
  orcaName: string
  signal: AbortSignal
}): Promise<ConversationMirrorPostResult | null> {
  const { link, direct, cloud, caller, clientMessageId, body, orcaName, signal } = params
  if (direct) {
    return direct.post(link, clientMessageId, body, signal)
  }
  const conversation = cloudConversation(link)
  const botId = link.bot?.botId
  if (!botId || !conversation || !cloud) {
    return null
  }
  return postSlackMirrorMessage(caller(cloud, botId), {
    clientMessageId,
    conversation,
    body,
    orcaName
  })
}

export function createInstalledSlackMirror(
  store: ExternalConversationLinkStore & { getBots?: () => readonly Bot[] },
  runtime: ExternalConversationsMirrorRuntime,
  emitTurnEnd: (event: ConversationTurnEnd) => boolean,
  onLinked: () => void,
  signal: AbortSignal
): SlackMirror {
  return new SlackMirror({
    accepts: isLarkOwnerDmMirrorLink,
    transport: () => runtime.larkHost?.mirror ?? null,
    store,
    cloud: () => runtime.getConnectorCloud?.() ?? null,
    orcaName: () => runtime.getConnectorCloud?.()?.orcaAccountName() ?? '',
    botSetting: (botId) => store.getBots?.().find((bot) => bot.id === botId)?.slackMirror,
    readMessage: async (sessionId, itemId) => {
      const reads = await getStructuredAgentSessionHost()?.journalReads(sessionId)
      const item = await reads?.item(itemId)
      return item?.body.kind === 'message' ? item.body : null
    },
    emitTurnEnd,
    onLinked,
    signal
  })
}
