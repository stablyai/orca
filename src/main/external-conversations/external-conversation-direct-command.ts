// Words Orca acts on itself when a person sends them alone in their direct message with a bot.
import { createHash } from 'node:crypto'
import { agentSessionConversationCommandFields } from '#shared/agent-session/conversation-context/agent-session-conversation-command'
import {
  agentSessionWriteNoticeParts,
  agentSessionWriteNoticeSentences
} from '#shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionRefusalFailure } from '#shared/agent-session/failures/agent-session-write-failure'
import {
  AGENT_SESSION_WRITE_NOTICE_COPY,
  type AgentSessionWriteNoticePart
} from '#shared/agent-session/failures/agent-session-write-notice-copy'
import { STRUCTURED_COMPOSER_FAILURE_COPY } from '#shared/agent-session/failures/structured-agent-session-composer-failure'
import { structuredAgentSessionCommandWriteRefusalCause } from '#shared/agent-session/failures/structured-agent-session-command-refusal-cause'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { CHAT_GONE_REFUSAL } from '#shared/connectors/connector-cloud-contract'
import { heldConversationCommandParts } from '#shared/native-chat/input/commands/structured-conversation-command-hold'
import { NATIVE_CHAT_NOTICE_COPY } from '#shared/native-chat/transcript/notices/native-chat-notice'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { joinSentences } from '#shared/text/sentence-joining'
import {
  SYSTEM_NOTE_TURN,
  type JournalConnectorFilledReply
} from '#shared/agent-session/journal/journal-connector-reply'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '#shared/agent-session/failures/agent-session-failure-words'
import { directCommandWord, isCompactCommand } from '#shared/connectors/direct-command-word'
import { isSlackDirectMessage } from '#shared/connectors/slack-direct-message'
import { slackPlaceOfRef } from '#shared/connectors/slack-place'
import { translateMain } from '../bots/shared-with-me/shared-bot-host-answers'
import { enqueueLocalFilledReply, localReplyJournal } from '../local-connectors/disconnect-replies'
import { agentFailureSay } from '../i18n/agent-failure-say'
import { refusalOf } from './external-conversation-chain'
import { callerFor, envelope, type ConversationChatHost } from './external-conversation-chat'
import {
  refused,
  type ConnectorMessage,
  type ConversationKey,
  type Delivery
} from './external-conversation-types'

/** The command a message is, from a person. `!new` is one only outside a thread or topic of a direct message. */
export function directCommandOf(
  { source, externalId }: ConversationKey,
  message: Partial<ConnectorMessage>
) {
  const { asker, images, notAnAnswer } = message
  const main =
    source === 'slack'
      ? isSlackDirectMessage({
          source,
          externalId,
          slackPlace: slackPlaceOfRef(asker?.messageRef) ?? undefined
        })
      : source === 'telegram'
        ? externalId.endsWith(':dm')
        : source === 'plugin'
          ? externalId.endsWith(':direct')
          : source !== 'lark' || externalId.endsWith(`:${asker?.place.id}`)
  const ordinary =
    !asker ||
    images?.length ||
    notAnAnswer ||
    asker.app ||
    asker.via ||
    (source === 'telegram' && message.choice)
  if (ordinary) {
    return null
  }
  if (isCompactCommand(source, asker.text)) {
    return 'compact'
  }
  const isNew =
    main && asker.place.kind === 'direct_message' && directCommandWord(asker.text) === 'new'
  return isNew ? 'new' : null
}

// The app's words name its own commands.
const asTyped = (words: string) =>
  words.replace(/\/clear\b/g, '!new').replace(/\/(?=compact\b|\{\{(?:command|name)\}\})/g, '!')
const sayFailure = agentFailureSay((key, english) => asTyped(translateMain(key, english)))

/** Why the chat did not take a command, in the app's words. */
export const commandRefused = (parts: readonly AgentSessionWriteNoticePart[]): string =>
  joinSentences(
    agentSessionWriteNoticeSentences(
      parts,
      (part) =>
        asTyped(
          translateMain(
            `components.native-chat.writeNotice.${part}`,
            AGENT_SESSION_WRITE_NOTICE_COPY[part]
          )
        ),
      sayFailure
    )
  )

/** Why the chat did not finish `!compact`. */
export const compactFailed = (failure: AgentSessionFailureFact) =>
  agentSessionFailureSentence(failure, 'row', { command: 'compact' }, sayFailure)
const compactUnavailable = (agent: string) => {
  const context = { agentName: formatAgentTypeLabel(agent) }
  return agentSessionFailureSentence({ kind: 'commandUnavailable' }, 'row', context, sayFailure)
}
const takesNoWords = () =>
  asTyped(
    translateMain(
      'components.native-chat.composerErrors.commandTakesNoArguments',
      STRUCTURED_COMPOSER_FAILURE_COPY.commandTakesNoArguments
    )
  ).replace('{{name}}', 'compact')

/** The operation a delivery asks for: the same one when a plugin's inbox sends it again as `id/2`. */
export const deliveryOperationId = (
  { source, externalId }: ConversationKey,
  deliveryId: string
) => {
  const first = source === 'plugin' ? deliveryId.split('/', 2).join('/') : deliveryId
  const digest = createHash('sha256').update(JSON.stringify([source, externalId, first]))
  return createStructuredAgentSessionOperationId(() => digest.digest('hex').slice(0, 32))
}

/** `!new` is the app's `/clear`, with its admission: null once cleared, else why not. */
export async function clearChat(
  chats: ConversationChatHost | undefined,
  key: ConversationKey,
  sessionId: string,
  deliveryId: string,
  signal: AbortSignal
): Promise<string | Delivery | null> {
  const chat = await chats?.ensure()
  if (!chat) {
    return refused('agent_not_reachable')
  }
  const fields = agentSessionConversationCommandFields('clear')
  // Delivered again, it is the clear it was, which the host then only replays.
  const id = deliveryOperationId(key, deliveryId)
  const last = chat.deps.store.getConversation(sessionId)?.conversationCommand?.operationId
  const operationId = last?.slice(-32) === id.slice(-32) ? last : id
  const mutation = envelope(
    chat,
    { sessionId },
    'agentSession.conversationCommand',
    fields,
    operationId
  )
  if (!mutation) {
    return refused(CHAT_GONE_REFUSAL)
  }
  if (signal.aborted) {
    return refused(refusalOf(signal))
  }
  const caller = callerFor({ sessionId })
  const params = { envelope: mutation, command: 'clear', userSend: true } as const
  try {
    const result = await chat.conversationCommand(caller, params)
    if (result.ok) {
      return null
    }
    if (result.refusal.details?.reason === 'journalStorageFull') {
      return refused('disk_full')
    }
    const failure = agentSessionRefusalFailure(result.refusal)
    // In the composer's order: background tasks, then a question, then the turn it holds.
    const asks = (await chat.currentWork(sessionId))?.hasActionablePrompt()
    const cause = structuredAgentSessionCommandWriteRefusalCause(failure)
    const hold = chat.hasChildWorkOpen(sessionId) ? 'background' : asks ? 'prompt' : cause
    return commandRefused(
      hold && hold !== 'retry'
        ? heldConversationCommandParts('clear', hold)
        : agentSessionWriteNoticeParts(failure, 'clear')
    )
  } catch {
    return { outcome: 'unknown', reason: 'writer_failed' }
  }
}

/** What `!compact` runs as; the app's words where the chat's agent can't, null for any other message. */
export async function compactOf(
  chats: ConversationChatHost | undefined,
  key: ConversationKey,
  sessionId: string,
  message: Partial<ConnectorMessage>
): Promise<string | { instructions?: string } | null> {
  if (directCommandOf(key, message) !== 'compact') {
    return null
  }
  const chat = await chats?.ensure()
  if (!chat) {
    return commandRefused(['notDoneCommand'])
  }
  const provider = chat.deps.store.getConversation(sessionId)?.provider
  if (!provider) {
    return null
  }
  const can = chat.deps.agents?.capabilities(provider)
  const instructions = message.asker!.text.trim().slice('!compact'.length).trim()
  if (!can?.compact) {
    return compactUnavailable(provider)
  }
  return !instructions ? {} : can.compactInstructions ? { instructions } : takesNoWords()
}

/** Whether a message is a command its chat takes, so an open question is not answered by it. */
export const answersNothing = async (
  chats: ConversationChatHost | undefined,
  key: ConversationKey,
  sessionId: string | undefined,
  message: Partial<ConnectorMessage>
): Promise<boolean> =>
  directCommandOf(key, message) === 'new' ||
  (sessionId !== undefined && (await compactOf(chats, key, sessionId, message)) !== null)

export const compacted = () =>
  translateMain('components.native-chat.notices.compaction', NATIVE_CHAT_NOTICE_COPY.compaction)
export const cleared = () =>
  translateMain(
    'components.native-chat.notices.contextCleared',
    NATIVE_CHAT_NOTICE_COPY.contextCleared
  )

/** Answers in Orca's own words, through the outbox every chat app posts from. */
export const sayInOrcasWords = (
  { source, externalId }: ConversationKey,
  sessionId: string,
  { account, bindingId, deliveryId }: { account: string; bindingId?: string; deliveryId: string },
  prose: string,
  outcome?: JournalConnectorFilledReply['outcome']
): Promise<boolean> =>
  enqueueLocalFilledReply(localReplyJournal(), {
    account,
    ...(bindingId ? { bindingId } : {}),
    deliveryId,
    conversation: { source, externalId },
    sessionId,
    prose,
    ...(outcome ? { outcome } : {}),
    filledAt: Date.now(),
    turnStartedAt: SYSTEM_NOTE_TURN
  })
