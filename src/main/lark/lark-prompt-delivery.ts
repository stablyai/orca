import { isSingleCardStatus } from './lark-single-card-scope'
import { clearTrailingPatchTimer, restorePromptStatus } from './lark-activity-patch'
import { patchLiveStatusCard } from './lark-status-card-patch'
import type { LarkTurnSlot } from './lark-status-cards'
// Prompt card posting (with text fallback on send error) and resolved-card patching for LarkBridge.
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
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
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt, LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'

export async function postLarkPromptCard(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  externalId: string,
  prompt: ConnectorPrompt,
  replyInThreadDisabled: Set<string>,
  original?: { stateStore: LarkStateStore; messageId: string }
): Promise<LarkPendingPrompt | null> {
  if (prompt.kind === 'unsupported') {
    return null
  }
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
  const rawTitle =
    prompt.kind === 'approval' ? `Approve ${prompt.tool}` : (prompt.header ?? 'Question')
  const body =
    prompt.kind === 'approval'
      ? (prompt.summary ?? '')
      : (await larkMentionText(client, target, prompt.question)).plain
  const card = buildPromptCard({
    singleCard: Boolean(original),
    promptId: prompt.promptId,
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
  if (original) {
    if (
      (await patchLiveStatusCard(
        client,
        original.stateStore,
        target.appId,
        original.messageId,
        card
      )) !== 'sent'
    ) {
      throw new Error('Failed to update Lark prompt')
    }
    sent = original
  } else {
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
  }
  return sent.messageId
    ? {
        appId: target.appId,
        externalId,
        promptId: prompt.promptId,
        kind: prompt.kind,
        title,
        openMessageId: sent.messageId,
        ...(original ? { singleCard: true } : {}),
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
  if (prompt.singleCard) {
    return
  }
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
    if (prompt.singleCard) {
      continue
    }
    const resolutionText =
      reason.kind === 'closed'
        ? 'This prompt is no longer pending.'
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

export async function handleLarkPromptSeamEvent(input: {
  client: LarkRestClient
  router: LarkRouter
  stateStore: LarkStateStore
  getBotNameForApp: (appId: string) => string
  replyInThreadDisabled: Set<string>
  appId: string
  activeSlot?: LarkTurnSlot
  activeTarget: LarkDeliveryTarget | undefined
  event: ConversationEvent
}): Promise<boolean> {
  const { client, appId, event } = input
  const { externalId } = event.conversation
  let original: { stateStore: LarkStateStore; messageId: string } | undefined
  if (event.kind === 'prompt') {
    const slot = input.activeSlot
    // 重启后按原话题找未结算的请求，不能把确认写到已交接的卡上。
    const card = slot
      ? slot.statusRef
        ? input.stateStore.getPendingStatusCard(appId, slot.statusRef)
        : undefined
      : input.stateStore
          .listPendingStatusCards(appId, externalId)
          .findLast((c) => !c.patchedAnswerDeliveryId)
    if (slot?.meta.singleCard || card?.singleCard) {
      if (!card || card.patchedAnswerDeliveryId || !isSingleCardStatus(input.stateStore, card)) {
        return false
      }
      if (slot) {
        clearTrailingPatchTimer(slot.meta)
      }
      if (
        !event.answered &&
        event.prompt.raisedBy === 'conversation' &&
        event.prompt.kind !== 'unsupported' &&
        event.prompt.options.length
      ) {
        original = { stateStore: input.stateStore, messageId: card.messageId }
      } else {
        if (
          event.answered &&
          input.router.promptCards.hasPending(externalId, event.prompt.promptId)
        ) {
          return true
        }
        await input.router.promptCards.handle(event, {
          post: async () => null,
          retire: (cards, why) => retireLarkPrompts(client, cards, why)
        })
        return restorePromptStatus(
          input,
          appId,
          externalId,
          card.messageId,
          event.answered ? undefined : event.prompt.promptId
        )
      }
    }
  }
  return input.router.promptCards.handle(event, {
    post: async (prompt) => {
      const target =
        input.activeTarget ??
        resolveLarkDeliveryTarget(input.stateStore, input.getBotNameForApp, appId, externalId)
      if (!target) {
        throw new Error('no Lark conversation to post the prompt to')
      }
      return postLarkPromptCard(
        client,
        target,
        externalId,
        prompt,
        input.replyInThreadDisabled,
        original
      )
    },
    retire: (cards, why) => retireLarkPrompts(client, cards, why)
  })
}

export async function answerLarkPrompt(input: {
  stateStore: LarkStateStore
  activeSlot?: LarkTurnSlot
  seam: ExternalConversationSeam | null
  host: () => ExternalConversationHost
  client: LarkRestClient | null
  router: LarkRouter
  resolveActorName?: (appId: string, openId: string) => string
  prompt: LarkPendingPrompt
  optionId: string
  actorOpenId: string
}): Promise<boolean> {
  const { seam, prompt, optionId } = input
  const delivery = seam
    ? await seam.answer(
        input.host(),
        { source: 'lark', externalId: prompt.externalId },
        prompt.promptId,
        optionId
      )
    : null
  if (delivery?.outcome !== 'accepted') {
    if (delivery?.outcome === 'refused' && delivery.reason === 'prompt_not_pending') {
      if (input.router.promptCards.find(`${prompt.appId}:${prompt.openMessageId}`) === prompt) {
        input.router.promptCards.drop(prompt)
      }
    }
    return false
  }
  if (prompt.singleCard) {
    const { appId, externalId, openMessageId } = prompt
    if (input.router.promptCards.find(`${appId}:${openMessageId}`) === prompt) {
      input.router.promptCards.drop(prompt)
      await restorePromptStatus(input, appId, externalId, openMessageId)
    }
    return true
  }
  void patchResolvedLarkPromptCard(
    input.client,
    prompt,
    optionId,
    input.actorOpenId,
    input.resolveActorName
  )
  return true
}
