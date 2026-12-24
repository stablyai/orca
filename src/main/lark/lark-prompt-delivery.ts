// Prompt card posting (with text fallback on send error) and resolved-card patching for LarkBridge.
import { randomUUID } from 'node:crypto'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { isAsyncQuestionPrompt } from '../external-conversations/external-conversation-async-questions'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { PromptCardRetirement } from '../external-conversations/connector-prompt-cards'
import {
  buildNoteCard,
  buildPromptCard,
  buildResolvedPromptCard,
  larkPlainWords
} from './lark-cards'
import {
  deliverLarkMessage,
  resolveLarkDeliveryTarget,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { larkMentionText } from './lark-mentions'
import { escapeCardMarkdown } from './lark-progress-cards'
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
  replyInThreadDisabled: Set<string>
): Promise<LarkPendingPrompt | null> {
  // Outside a DM an Orca-raised prompt shows neither its text nor its option labels.
  if (prompt.raisedBy === 'orca' && target.isGroup) {
    await deliverLarkMessage(
      client,
      target,
      'interactive',
      buildNoteCard('Needs attention in Orca.'),
      { replyInThreadDisabled }
    )
    return null
  }
  if (prompt.kind === 'unsupported') {
    const { plain } = await larkMentionText(
      client,
      target,
      prompt.text ?? 'Needs attention in Orca.'
    )
    // Line starts too: a "1." or "-" makes a list, which joins the option lines under it.
    const text = escapeCardMarkdown(plain).replace(/^([ \t]*(?:\d+(?=[.)])|(?=[-+#=|])))/gm, '$1\\')
    const question = `${text}\n\nAnswer in Orca to continue.`
    const asked: ConnectorPrompt = { ...prompt, kind: 'question', question, options: [] }
    return postLarkPromptCard(client, target, externalId, asked, replyInThreadDisabled)
  }
  const rawTitle =
    prompt.kind === 'approval' ? `Approve ${prompt.tool}` : (prompt.header ?? 'Question')
  const body =
    prompt.kind === 'approval'
      ? (prompt.summary ?? '')
      : (await larkMentionText(client, target, prompt.question)).plain
  const card = buildPromptCard({
    promptId: prompt.promptId,
    externalId,
    kind: prompt.kind,
    title: rawTitle,
    body,
    options: prompt.options.map((opt) => ({
      id: opt.id,
      label: opt.label,
      style:
        opt.id === 'allow' || opt.id === 'approve' ? ('primary' as const) : ('default' as const)
    })),
    footerText: target.botName
  })
  const title = card.header?.title.content ?? rawTitle
  let sent: { messageId: string }
  try {
    sent = await deliverLarkMessage(client, target, 'interactive', card, {
      replyInThreadDisabled
    })
  } catch (error: unknown) {
    console.warn('[lark-bridge] failed to post prompt card; falling back to text prompt', {
      appId: target.appId,
      promptId: prompt.promptId,
      error
    })
    const fallbackText =
      prompt.kind === 'approval'
        ? `${title}: please approve or deny in Orca.`
        : `${title}: please answer in Orca.`
    await deliverLarkMessage(
      client,
      target,
      'text',
      { text: larkPlainWords(fallbackText) },
      { replyInThreadDisabled }
    )
    return null
  }
  return sent.messageId
    ? {
        appId: target.appId,
        externalId,
        promptId: prompt.promptId,
        kind: prompt.kind,
        title,
        openMessageId: sent.messageId,
        chatId: target.chatId,
        isGroup: target.isGroup,
        ...(isAsyncQuestionPrompt(prompt) ? { answeredByMessage: true as const } : {}),
        options: prompt.options.map((opt) => ({ id: opt.id, label: opt.label }))
      }
    : null
}

function escapeLarkMarkdownInline(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_{}[\]()#~|]/g, '\\$&')
}

export async function patchResolvedLarkPromptCard(
  client: LarkRestClient | null | undefined,
  prompt: LarkPendingPrompt,
  optionId: string,
  actorOpenId: string,
  resolveActorName?: (appId: string, openId: string) => string
): Promise<void> {
  const optionLabel = prompt.options?.find((opt) => opt.id === optionId)?.label ?? optionId
  const actorName = resolveActorName?.(prompt.appId, actorOpenId) || 'a member'
  const resolved = buildResolvedPromptCard({
    title: prompt.title,
    resolutionText: `Answered by ${escapeLarkMarkdownInline(actorName)}: **${escapeLarkMarkdownInline(optionLabel)}**`
  })
  await client?.patchCardMessage(prompt.openMessageId, resolved).catch((error: unknown) => {
    console.warn('[lark-bridge] failed to patch resolved prompt card', {
      appId: prompt.appId,
      promptId: prompt.promptId,
      error
    })
  })
}

/** Prompts answered in Orca, superseded, or whose turn ended lose their buttons and say so. */
export async function retireLarkPrompts(
  client: LarkRestClient | null | undefined,
  prompts: readonly LarkPendingPrompt[],
  reason: PromptCardRetirement
): Promise<void> {
  for (const prompt of prompts) {
    const resolutionText =
      reason.kind === 'closed'
        ? 'This prompt is no longer pending.'
        : reason.kind === 'answered_here'
          ? '✓ Answered here'
          : `✓ ${
              reason.answeredWith
                ? `${prompt.kind === 'approval' ? '' : 'Selected: '}${escapeLarkMarkdownInline(reason.answeredWith)} in Orca`
                : 'Answered in Orca'
            }`
    const resolved = buildResolvedPromptCard({ title: prompt.title, resolutionText })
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
    post: async (prompt) => {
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
      return postLarkPromptCard(client, target, externalId, prompt, input.replyInThreadDisabled)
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
  resolveActorName?: (appId: string, openId: string) => string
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
    const actorName = input.resolveActorName?.(prompt.appId, actorOpenId)
    const delivery = seam
      ? await seam.answer(
          input.host(),
          { source: 'lark', externalId: prompt.externalId },
          prompt.promptId,
          optionId,
          {
            deliveryId,
            asker: {
              userId: actorOpenId,
              ...(actorName ? { name: actorName } : {}),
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
    void patchResolvedLarkPromptCard(
      input.client,
      prompt,
      optionId,
      actorOpenId,
      input.resolveActorName
    )
    return true
  } finally {
    inFlight.delete(cardKey)
  }
}
