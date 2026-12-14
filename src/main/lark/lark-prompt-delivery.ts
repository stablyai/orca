// Prompt card posting (with text fallback on send error) and resolved-card patching for LarkBridge.
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { buildNoteCard, buildPromptCard, buildResolvedPromptCard } from './lark-cards'
import {
  deliverLarkMessage,
  resolveLarkDeliveryTarget,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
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
    ).catch(() => undefined)
    return null
  }
  const rawTitle =
    prompt.kind === 'approval' ? `Approve ${prompt.tool}` : (prompt.header ?? 'Question')
  const body = prompt.kind === 'approval' ? (prompt.summary ?? '') : prompt.question
  const card = buildPromptCard({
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
      { text: fallbackText },
      { replyInThreadDisabled }
    ).catch(() => undefined)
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
        ownerOnly: prompt.kind === 'approval' || prompt.raisedBy === 'orca',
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
  const fallbackActor = prompt.ownerOnly ? 'the owner' : 'a member'
  const actorName = resolveActorName?.(prompt.appId, actorOpenId) || fallbackActor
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
  answeredWith?: string
): Promise<void> {
  for (const prompt of prompts) {
    const how = answeredWith
      ? `${prompt.kind === 'approval' ? '' : 'Selected: '}${escapeLarkMarkdownInline(answeredWith)} in Orca`
      : 'Answered in Orca'
    const resolved = buildResolvedPromptCard({
      title: prompt.title,
      resolutionText: `✓ ${how}`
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

export async function handleLarkPromptEvent(input: {
  client: LarkRestClient
  router: LarkRouter
  stateStore: LarkStateStore
  getBotNameForApp: (appId: string) => string
  replyInThreadDisabled: Set<string>
  appId: string
  activeTarget: LarkDeliveryTarget | undefined
  event: Extract<ConversationEvent, { kind: 'prompt' }>
}): Promise<void> {
  const { client, router, appId, event } = input
  const { externalId } = event.conversation
  if (event.answered) {
    const open = router.takePendingPrompts(
      externalId,
      (entry) => entry.promptId === event.prompt.promptId
    )
    await retireLarkPrompts(client, open, event.answeredWith)
    return
  }
  if (router.hasPendingPrompt(externalId, event.prompt.promptId)) {
    return
  }
  const superseded = router.takePendingPrompts(
    externalId,
    (entry) => entry.promptId !== event.prompt.promptId
  )
  await retireLarkPrompts(client, superseded)
  const target =
    input.activeTarget ??
    resolveLarkDeliveryTarget(input.stateStore, input.getBotNameForApp, appId, externalId)
  const registered = target
    ? await postLarkPromptCard(
        client,
        target,
        externalId,
        event.prompt,
        input.replyInThreadDisabled
      )
    : null
  if (registered) {
    router.registerPendingPrompt(registered)
  }
}

export async function answerLarkPrompt(input: {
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
      input.router.takePendingPrompts(
        prompt.externalId,
        (entry) => entry.openMessageId === prompt.openMessageId
      )
    }
    return false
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
