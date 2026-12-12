// Prompt card posting (with text fallback on send error) and resolved-card patching for LarkBridge.
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import { buildPromptCard, buildResolvedPromptCard } from './lark-cards'
import { deliverLarkMessage, type ActiveLarkTurnUi } from './lark-bridge-delivery'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt } from './lark-router'

export async function postLarkPromptCard(
  client: LarkRestClient,
  turn: ActiveLarkTurnUi,
  externalId: string,
  prompt: ConnectorPrompt,
  replyInThreadDisabled: Set<string>
): Promise<LarkPendingPrompt | null> {
  if (prompt.kind === 'unsupported') {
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
    footerText: turn.botName
  })
  const title = card.header?.title.content ?? rawTitle
  let sent: { messageId: string }
  try {
    sent = await deliverLarkMessage(client, turn, 'interactive', card, {
      replyInThreadDisabled
    })
  } catch (error: unknown) {
    console.warn('[lark-bridge] failed to post prompt card; falling back to text prompt', {
      appId: turn.appId,
      promptId: prompt.promptId,
      error
    })
    const fallbackText =
      prompt.kind === 'approval'
        ? `${title}: please approve or deny in Orca.`
        : `${title}: please answer in Orca.`
    await deliverLarkMessage(
      client,
      turn,
      'text',
      { text: fallbackText },
      { replyInThreadDisabled }
    ).catch(() => undefined)
    return null
  }
  return sent.messageId
    ? {
        appId: turn.appId,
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
