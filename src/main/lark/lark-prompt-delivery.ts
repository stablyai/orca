// Prompt card posting (with text fallback on send error) and resolved-card patching for LarkBridge.
import { randomUUID } from 'node:crypto'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { SKIP_CLARIFY } from '../external-conversations/external-conversation-clarification'
import { isAsyncQuestionPrompt } from '../external-conversations/external-conversation-async-questions'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type {
  PostedCard,
  PromptCardRetirement
} from '../external-conversations/connector-prompt-cards'
import {
  buildNoteCard,
  buildPromptCard,
  buildResolvedPromptCard,
  LARK_CARD_TITLE_MAX_BYTES,
  larkPlainWords
} from './lark-cards'
import {
  deliverLarkMessage,
  resolveLarkDeliveryTarget,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import {
  fillLarkWords,
  larkCardText,
  larkOptionText,
  mapLarkCardText,
  type LarkCardText
} from './lark-card-words'
import { larkMentionText } from './lark-mentions'
import { escapeCardMarkdown, truncateUtf8 } from './lark-progress-cards'
import { larkReplyAccount } from './lark-message-text'
import { noteLarkRequest } from './lark-own-answers'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt, LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'

export async function postLarkPromptCard(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  externalId: string,
  prompt: ConnectorPrompt,
  replyInThreadDisabled: Set<string>,
  options: { note?: LarkCardText; remember?: (id: string) => Promise<void> } = {}
): Promise<PostedCard<LarkPendingPrompt> | null> {
  const pending = () => buildNoteCard(larkCardText((words) => words.needsAttention))
  // Outside a DM an Orca-raised prompt shows neither its text nor its option labels.
  if (prompt.raisedBy === 'orca' && target.isGroup) {
    await deliverLarkMessage(client, target, 'interactive', pending(), { replyInThreadDisabled })
    return null
  }
  if (prompt.kind === 'unsupported') {
    const { plain } = await larkMentionText(client, target, prompt.text ?? '')
    // Line starts too: a "1." or "-" makes a list, which joins the option lines under it.
    const question = escapeCardMarkdown(plain).replace(
      /^([ \t]*(?:\d+(?=[.)])|(?=[-+#=|])))/gm,
      '$1\\'
    )
    const note = larkCardText((words) =>
      question.trim() ? words.answerInOrca : `${words.needsAttention}\n\n${words.answerInOrca}`
    )
    const asked: ConnectorPrompt = { ...prompt, kind: 'question', question, options: [] }
    return postLarkPromptCard(client, target, externalId, asked, replyInThreadDisabled, { note })
  }
  const title: string | LarkCardText =
    prompt.kind === 'approval'
      ? larkCardText(({ approve }) => {
          // Some languages say "approve" after the tool, so a long tool is cut, not the title.
          const room = LARK_CARD_TITLE_MAX_BYTES - Buffer.byteLength(approve)
          return fillLarkWords(approve, { tool: truncateUtf8(prompt.tool, room) })
        })
      : (prompt.header ?? larkCardText((words) => words.question))
  const body =
    prompt.kind === 'approval'
      ? (prompt.summary ?? '')
      : (await larkMentionText(client, target, prompt.question)).plain
  const card = buildPromptCard({
    promptId: prompt.promptId,
    externalId,
    kind: prompt.kind,
    title,
    body,
    note: options.note,
    options: prompt.options.map((opt) => ({
      ...opt,
      style:
        opt.id === 'allow' || opt.id === 'approve' ? ('primary' as const) : ('default' as const)
    }))
  })
  let sent: { messageId: string }
  try {
    const initial = options.remember ? pending() : card
    sent = await deliverLarkMessage(client, target, 'interactive', initial, {
      replyInThreadDisabled
    })
  } catch (error: unknown) {
    console.warn('[lark-bridge] failed to post prompt card; falling back to text prompt', {
      appId: target.appId,
      promptId: prompt.promptId,
      error
    })
    const shownTitle = card.header?.title.content
    const fallbackText =
      prompt.kind === 'approval'
        ? `${shownTitle}: please approve or deny in Orca.`
        : `${shownTitle}: please answer in Orca.`
    const content = { text: larkPlainWords(fallbackText) }
    await deliverLarkMessage(client, target, 'text', content, { replyInThreadDisabled })
    return null
  }
  const { messageId } = sent
  if (!messageId) {
    return null
  }
  await options.remember?.(messageId)
  return {
    activate: options.remember ? () => client.patchCardMessage(messageId, card) : undefined,
    appId: target.appId,
    externalId,
    promptId: prompt.promptId,
    kind: prompt.kind,
    title,
    openMessageId: messageId,
    chatId: target.chatId,
    isGroup: target.isGroup,
    ...(isAsyncQuestionPrompt(prompt) ? { answeredByMessage: true as const } : {}),
    options: prompt.options
  }
}

function escapeLarkMarkdownInline(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_{}[\]()#~|]/g, '\\$&')
}

const inline = (text: string): string => escapeLarkMarkdownInline(truncateUtf8(text, 1024))

/** `by`: who answered, or where. */
const larkAnswerLine = (label: string, by?: string | null): string =>
  `✓ **${inline(label)}**${by ? ` · ${inline(by)}` : ''}`

export async function patchResolvedLarkPromptCard(
  client: LarkRestClient | null | undefined,
  prompt: LarkPendingPrompt,
  optionId: string,
  actorName: string | null | undefined
): Promise<void> {
  const option = prompt.options?.find((opt) => opt.id === optionId)
  const resolved = buildResolvedPromptCard({
    title: prompt.title,
    note: mapLarkCardText(option ? larkOptionText(option) : optionId, (label) =>
      larkAnswerLine(label, actorName)
    )
  })
  await client?.patchCardMessage(prompt.openMessageId, resolved).catch((error: unknown) => {
    console.warn('[lark-bridge] failed to patch resolved prompt card', {
      appId: prompt.appId,
      promptId: prompt.promptId,
      error
    })
  })
}

const RETIRED_WORDS = {
  closed: 'noLongerPending',
  answered_here: 'answeredHere',
  answered: 'answeredInOrca'
} as const

/** Prompts answered in Orca, superseded, or whose turn ended lose their buttons and say so. */
export async function retireLarkPrompts(
  client: LarkRestClient | null | undefined,
  prompts: readonly LarkPendingPrompt[],
  reason: PromptCardRetirement
): Promise<void> {
  for (const prompt of prompts) {
    const label = reason.kind === 'answered' ? reason.answeredWith : undefined
    const own = prompt.options?.find((opt) => opt.label === label)?.own
    const resolved = buildResolvedPromptCard({
      title: prompt.title,
      note: larkCardText((words) => {
        const line = words[RETIRED_WORDS[reason.kind]]
        if (label) {
          return larkAnswerLine(own ? words[own] : label, line)
        }
        return reason.kind === 'closed' ? line : `✓ ${line}`
      })
    })
    await client?.patchCardMessage(prompt.openMessageId, resolved).catch((error: unknown) => {
      console.warn('[lark-bridge] failed to patch retired prompt card', {
        appId: prompt.appId,
        promptId: prompt.promptId,
        error
      })
    })
  }
}

export function handleLarkPromptSeamEvent(input: {
  client: LarkRestClient
  router: LarkRouter
  stateStore: LarkStateStore
  seam?: () => ExternalConversationSeam | null
  getBotNameForApp: (appId: string) => string
  replyInThreadDisabled: Set<string>
  appId: string
  activeTarget: LarkDeliveryTarget | undefined
  event: ConversationEvent
}): Promise<boolean> {
  const { client, appId, event } = input
  const { externalId } = event.conversation
  return input.router.promptCards.handle(event, {
    post: async (prompt, acceptsReply) => {
      const saved = resolveLarkDeliveryTarget(
        input.stateStore,
        input.getBotNameForApp,
        appId,
        externalId
      )
      // The running card's target names the message it opened on; the topic may hold a newer one by now.
      const latestMessageId = saved?.latestMessageId ?? input.activeTarget?.latestMessageId
      const target = input.activeTarget ? { ...input.activeTarget, latestMessageId } : saved
      if (!target) {
        throw new Error('no Lark conversation to post the prompt to')
      }
      const remember = (id: string) => input.stateStore.rememberQuestionCard(appId, id)
      return postLarkPromptCard(client, target, externalId, prompt, input.replyInThreadDisabled, {
        remember: acceptsReply ? remember : undefined
      })
    },
    retire: (cards, why) => retireLarkPrompts(client, cards, why),
    onShown: (promptId) => input.seam?.()?.promptShown?.(event.conversation, promptId)
  })
}

const inFlightLarkAnswers = new WeakMap<LarkRouter, Set<string>>()

export const openLarkAsyncQuestion = (
  deps: { seam: () => ExternalConversationSeam | null; host: () => ExternalConversationHost },
  externalId: string,
  promptId: string
) =>
  deps.seam()?.openAsyncQuestion(deps.host(), { source: 'lark', externalId }, promptId) ??
  Promise.resolve(null)

export async function answerLarkPrompt(input: {
  seam: ExternalConversationSeam | null
  host: () => ExternalConversationHost
  client: LarkRestClient | null
  router: LarkRouter
  resolveActorName?: (appId: string, openId: string) => string | null
  prompt: LarkPendingPrompt
  optionId: string
  actorOpenId: string
  role?: 'owner' | 'member'
  bindingId?: string
}): Promise<boolean> {
  const { seam, prompt, optionId, actorOpenId, role, bindingId, router } = input
  const cardKey = `${prompt.appId}:${prompt.openMessageId}`
  const inFlight = inFlightLarkAnswers.get(router) ?? new Set<string>()
  inFlightLarkAnswers.set(router, inFlight)
  // Ignore concurrent duplicate clicks without dropping or retiring the open card.
  if (inFlight.has(cardKey)) {
    return false
  }
  inFlight.add(cardKey)
  const deliveryId = `prompt-answer:${prompt.promptId}:${randomUUID()}`
  try {
    const name = input.resolveActorName?.(prompt.appId, actorOpenId)
    const delivery = seam
      ? await seam.answer(
          input.host(),
          { source: 'lark', externalId: prompt.externalId },
          prompt.promptId,
          optionId,
          {
            deliveryId,
            isStale:
              optionId === SKIP_CLARIFY
                ? () => !router.canAnswerNow(prompt.appId, actorOpenId, bindingId)
                : undefined,
            asker: {
              userId: actorOpenId,
              name: name ?? (role === 'owner' ? 'the owner' : 'a member'),
              role: role ?? 'member',
              text: optionId,
              place: {
                kind: prompt.isGroup ? 'channel' : 'direct_message',
                id: prompt.chatId ?? prompt.externalId
              },
              context: []
            },
            reply: {
              account: larkReplyAccount(prompt.appId),
              ...(bindingId ? { bindingId } : {})
            }
          }
        )
      : null
    if (delivery?.outcome !== 'accepted') {
      if (delivery?.outcome === 'refused' && delivery.reason === 'prompt_not_pending') {
        router.promptCards.drop(prompt, false)
      }
      return false
    }
    if (prompt.answeredByMessage) {
      noteLarkRequest(prompt.externalId, deliveryId)
    }
    void patchResolvedLarkPromptCard(input.client, prompt, optionId, name)
    return true
  } finally {
    inFlight.delete(cardKey)
  }
}
