// A conversation's native chat (structured session): its deliveries, prompts, turns and Stop.
import { randomUUID } from 'node:crypto'
import {
  askersDeliveryId,
  openerAnswerDeliveryId,
  opensConversationReport
} from './external-conversation-turn-opener'
import {
  endedTurn,
  endedTurnAttribution,
  type EndedChatTurn
} from './external-conversation-ended-turn'
import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionMutationEnvelope } from '#shared/agent-session/agent-session-wire'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { isBotAgent } from '#shared/bot-types'
import {
  findLinkForSession,
  sameConversation,
  type ExternalConversationLinkStore
} from './external-conversation-links'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { StructuredAgentTurnHost } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import type { ChatHostRuntime } from '../runtime/session-tabs/chat/structured-chat-host-contract'
import { refusalOf } from './external-conversation-chain'
import { refused, type Delivery } from './external-conversation-types'
/** The pane key a chat's status row is published under: its conversation's. */
export { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'

export type ConversationSwitchRecord = Pick<
  AgentSessionRecord,
  'provider' | 'providerSwitchedAtFence' | 'stagedTargetSelection'
>

/** What the seam reads of the native-chat host. */
export type ConversationChat = StructuredAgentTurnHost &
  Pick<
    StructuredAgentSessionHost,
    | 'subscribeTurnCompletions'
    | 'journalReads'
    | 'currentWork'
    | 'publishedWork'
    | 'conversation'
    | 'observeJournalPublications'
    | 'conversationCommand'
    | 'hasChildWorkOpen'
  > & {
    mutations: Pick<StructuredAgentSessionHost['mutations'], 'respondToPrompt' | 'cancel'>
    readStatusSummary?: StructuredAgentSessionHost['readStatusSummary']
    willAskAgain?: StructuredAgentSessionHost['willAskAgain']
    deps: {
      store: {
        getConversation(sessionId: string): {
          currentFence: number
          provider?: string
          asyncQuestionsSkippedThrough?: string
          conversationCommand?: { operationId: string }
        } | null
        getRecord?(sessionId: string): ConversationSwitchRecord | null
      }
      agents?: Pick<StructuredAgentSessionHost['deps']['agents'], 'capabilities'>
      journalDatabase?: Pick<
        StructuredAgentSessionHost['deps']['journalDatabase'],
        'isClosed' | 'readers'
      >
    }
  }

/** The native-chat host is installed lazily and can be replaced, so readers follow it. */
export type ConversationChatHost = {
  current: () => ConversationChat | null
  /** Installs the host if needed; null when it cannot be. */
  ensure: () => Promise<ConversationChat | null>
  onChanged: (listener: () => void) => () => void
}

export function runtimeChatHost(runtime: ChatHostRuntime): ConversationChatHost {
  return {
    current: getStructuredAgentSessionHost,
    ensure: async () => {
      await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
      return getStructuredAgentSessionHost()
    },
    onChanged: onStructuredAgentSessionHostChanged
  }
}

export function currentChat(chats: ConversationChatHost | undefined): ConversationChat | null {
  return chats?.current() ?? null
}

/** Live provider of a linked chat, falling back to the agent recorded on its link. */
export function liveLinkAgent(
  agentOf: ((sessionId: string) => string | undefined) | undefined,
  link: Pick<ExternalConversationLink, 'sessionId' | 'agent'>
): ExternalConversationLink['agent'] {
  const live = agentOf?.(link.sessionId)
  return live && isBotAgent(live) ? live : link.agent
}

/** Live provider of a session on `chats`, or undefined when absent. */
export function sessionProviderOf(
  chats: ConversationChatHost | undefined,
  sessionId: string
): string | undefined {
  return chats?.current()?.deps?.store?.getConversation(sessionId)?.provider
}

/** A chat's prompt raised or turn ended, as its host's own feed reports it. */
export type ChatNews =
  // promptId: the prompt whose attention hold ended; absent when news only asks for a re-read.
  | { kind: 'prompt'; sessionId: string; promptId?: string }
  | { kind: 'closed'; sessionId: string }
  | {
      kind: 'turn-ended'
      sessionId: string
      outcome: AgentJournalTurnOutcome
      /** Read in full from the journal, only for linked chats; the status row keeps a short preview. */
      readTurn: () => Promise<EndedChatTurn>
      /** Only whom the turn acts for (its opener, the deliveries it answered and who typed what it
       *  took), read by index. */
      readAttribution?: () => Promise<Pick<EndedChatTurn, 'opener' | 'stamps' | 'typedByAnother'>>
      at: number
    }

/** Turn news skips chats on purpose; their host's feed is the source, followed across reinstalls. */
export function watchChatNews(
  chats: ConversationChatHost,
  listener: (news: ChatNews) => void,
  onPlan?: (sessionId: string, revision: string) => void,
  // A turn's words go out with that turn, even when its workers hold its end.
  includeHeld = true
): () => void {
  const subscribe = (chat: ConversationChat | null): (() => void) =>
    chat?.subscribeTurnCompletions({
      id: 'external-conversations',
      includePrompts: true,
      includeReopened: true,
      // Two writes can have the same preview and therefore no pane change.
      onObserved: onPlan
        ? (sessionId, running) => {
            const revision = running && chat.publishedWork(sessionId)?.planWrite?.revision
            if (revision) {
              onPlan(sessionId, revision)
            }
          }
        : undefined,
      includeHeld,
      onClosed: (sessionId) => listener({ kind: 'closed', sessionId }),
      emit: (event) => {
        if (event.type === 'prompt') {
          listener({
            kind: 'prompt',
            sessionId: event.prompt.sessionId,
            promptId: event.prompt.promptId
          })
        } else if (event.type === 'completion') {
          const { sessionId, outcome, completedAt } = event.completion
          listener({
            kind: 'turn-ended',
            sessionId,
            outcome,
            readTurn: () =>
              endedTurn(chat, sessionId, event.completion.turnId, event.completion.journalCursor),
            readAttribution: () =>
              endedTurnAttribution(
                chat,
                sessionId,
                event.completion.turnId,
                event.completion.journalCursor
              ),
            at: completedAt
          })
        }
      }
    }) ?? (() => {})
  let release = subscribe(chats.current())
  const stopFollowing = chats.onChanged(() => {
    release()
    release = subscribe(chats.current())
  })
  return () => {
    stopFollowing()
    release()
  }
}

/** Whether mail finishing its conversation's ask (isConversationReport) opened the chat's running turn;
 *  read from its journal, so it holds across watches and restarts. */
function runningTurnOpenedByConversationReport(
  chats: ConversationChatHost | undefined,
  sessionId: string,
  link: Pick<ExternalConversationLink, 'source' | 'externalId' | 'bot'> | undefined
): boolean {
  const opener = currentChat(chats)?.publishedWork(sessionId)?.activeTurnOpener
  return Boolean(opener && link && opensConversationReport(opener.body, link))
}

/** The single connector delivery the chat's running turn answers, if any; for work it starts or posts,
 *  only while that work is for whoever asked it (`workIsFor`). */
export function runningTurnAnswerDeliveryId(
  chats: ConversationChatHost | undefined,
  sessionId: string,
  link: Pick<ExternalConversationLink, 'source' | 'externalId'> | undefined,
  workIsFor?: readonly BotRequestAsker[]
): string | undefined {
  const work = currentChat(chats)?.publishedWork(sessionId)
  const opener = work?.activeTurnOpener
  if (!opener || !link) {
    return undefined
  }
  if (!workIsFor) {
    return openerAnswerDeliveryId(opener.body, link)
  }
  const theirs = askersDeliveryId(opener.body, link, workIsFor)
  const begunBy = work?.activeTurnBegunBy?.body
  if (!begunBy) {
    return theirs
  }
  // Two messages of one person keep the first's id: the cloud credits none sent into a running turn.
  const began = askersDeliveryId(begunBy, link, workIsFor)
  const sameWriter = opener.body.kind === 'message' && opener.body.connectorDelivery !== undefined
  return began && sameWriter ? (theirs ?? began) : began
}

/** Whether a chat's running turn is its conversation's (conversationOwnsTurn): a delivery it took
 *  (`pending`), a continuation claiming the link's requests, or mail finishing its ask. */
export function chatTurnFacts(
  chats: ConversationChatHost | undefined,
  store: ExternalConversationLinkStore,
  pending: (sessionId: string) => boolean
) {
  // A continuation answering this link's requests a restart or usage limit cut: durable, unlike a
  // delivery's mark. One claiming another conversation's (the chat moved since) is not this one's.
  const claimed = (sessionId: string): boolean => {
    const opener = currentChat(chats)?.publishedWork(sessionId)?.activeTurnOpener
    const claim = opener?.body.kind === 'message' ? opener.body.connectorClaim : undefined
    const link = claim && findLinkForSession(store, sessionId)?.link
    return !!link && claim.origin.some((stamp) => sameConversation(link, stamp.conversation))
  }
  return {
    delivered: (sessionId: string) => pending(sessionId) || claimed(sessionId),
    reported: (sessionId: string) =>
      runningTurnOpenedByConversationReport(
        chats,
        sessionId,
        findLinkForSession(store, sessionId)?.link
      )
  }
}

export function callerFor(link: Pick<ExternalConversationLink, 'sessionId'>): {
  callerKey: string
} {
  return { callerKey: `trusted-local:connector:${link.sessionId}` }
}

export function envelope(
  chat: ConversationChat,
  link: Pick<ExternalConversationLink, 'sessionId'>,
  method: string,
  fields: Record<string, unknown>,
  clientOperationId = createStructuredAgentSessionOperationId(randomUUID)
): AgentSessionMutationEnvelope | null {
  const conversation = chat.deps.store.getConversation(link.sessionId)
  if (!conversation) {
    return null
  }
  return {
    sessionId: link.sessionId,
    clientOperationId,
    expectedRuntimeFence: conversation.currentFence,
    payloadFingerprint: computeAgentSessionPayloadFingerprint({
      method,
      sessionId: link.sessionId,
      fields
    })
  }
}

/** Neither working nor waiting on a prompt; an uninstalled chat runs nothing. */
export function chatIsIdle(chat: ConversationChat | null, sessionId: string): boolean {
  const work = chat?.publishedWork(sessionId)
  return !work || (!work.working && !work.actionablePrompts.length)
}

/** The chat's own Stop, which also settles a pending prompt; an idle or uninstalled chat has nothing to stop. */
export async function stopChat(
  chat: ConversationChat | null,
  link: Pick<ExternalConversationLink, 'sessionId'>,
  signal?: AbortSignal,
  turnIsCurrent?: () => boolean
): Promise<Delivery> {
  const work = await chat?.currentWork(link.sessionId)
  if (!chat || !work || (!work.working() && !work.hasActionablePrompt())) {
    return { outcome: 'accepted' }
  }
  const mutation = envelope(chat, link, 'agentSession.cancel', {})
  if (!mutation) {
    return refused('agent_not_reachable')
  }
  if (signal?.aborted) {
    return refused(refusalOf(signal))
  }
  // Reading work can yield to a new turn. The mutation below addresses the whole session.
  if (turnIsCurrent && !turnIsCurrent()) {
    return refused('turn_not_running')
  }
  try {
    const result = await chat.mutations.cancel(callerFor(link), { envelope: mutation })
    return result.ok ? { outcome: 'accepted' } : refused('agent_not_reachable')
  } catch {
    return { outcome: 'unknown', reason: 'writer_failed' }
  }
}
