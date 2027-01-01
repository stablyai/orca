import type { ConnectorPrompt } from '#shared/connectors/connector-cloud-contract'
import { parseWeComConversationExternalId } from '#shared/connectors/wecom-addressing'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { WeComBotCredential } from './wecom-credential-store'
import type { PendingWeComPrompt } from './wecom-prompt-format'
import { formatWeComPromptText, sendMarkdownWeCom } from './wecom-prompt-format'
import type { WeComTransport } from './wecom-transport'

export type WeComPendingPromptEntry = PendingWeComPrompt & { delivered?: boolean }

export type PromptPublishDeps = {
  pendingPrompts: Map<string, WeComPendingPromptEntry>
  retries: Map<string, number>
  timers: Map<string, ReturnType<typeof setTimeout>>
  inFlight: Map<string, Promise<void>>
  getCredential: (botWid: string) => WeComBotCredential | undefined
  getTransport: (botWid: string) => WeComTransport | null
  seam: () => ExternalConversationSeam | null
  now: () => number
}

const promptKeyOf = (externalId: string, promptId: string): string => `${externalId}\0${promptId}`

/** Clear retry timers/budgets for `externalId` (or one prompt), optionally keeping one prompt's entry. */
export function clearWeComPromptRetryState(
  ctx: Pick<PromptPublishDeps, 'retries' | 'timers'>,
  externalId: string,
  keepPromptId?: string,
  promptId?: string
): void {
  const prefix = `${externalId}\0`
  const keepKey = keepPromptId === undefined ? undefined : `${prefix}${keepPromptId}`
  const onlyKey = promptId === undefined ? undefined : `${prefix}${promptId}`
  for (const key of ctx.timers.keys()) {
    if ((onlyKey ? key === onlyKey : key.startsWith(prefix)) && key !== keepKey) {
      clearTimeout(ctx.timers.get(key))
      ctx.timers.delete(key)
    }
  }
  for (const key of ctx.retries.keys()) {
    if ((onlyKey ? key === onlyKey : key.startsWith(prefix)) && key !== keepKey) {
      ctx.retries.delete(key)
    }
  }
}

/** Publishes a prompt to WeCom and confirms `promptShown` only after a send succeeds; retries on failure. */
export async function publishWeComPrompt(
  ctx: PromptPublishDeps,
  externalId: string,
  prompt: ConnectorPrompt
): Promise<void> {
  const promptKey = promptKeyOf(externalId, prompt.promptId)
  const inflight = ctx.inFlight.get(promptKey)
  if (inflight) {
    return inflight
  }
  const task = publishWeComPromptOnce(ctx, externalId, prompt, promptKey)
  ctx.inFlight.set(promptKey, task)
  try {
    await task
  } finally {
    if (ctx.inFlight.get(promptKey) === task) {
      ctx.inFlight.delete(promptKey)
    }
  }
}

async function publishWeComPromptOnce(
  ctx: PromptPublishDeps,
  externalId: string,
  prompt: ConnectorPrompt,
  promptKey: string
): Promise<void> {
  const target = parseWeComConversationExternalId(externalId)
  const cred = target ? ctx.getCredential(target.botWid) : undefined
  const transport = target ? ctx.getTransport(target.botWid) : null
  if (!target || !cred || !transport) {
    return
  }
  const existing = ctx.pendingPrompts.get(externalId)
  if (existing?.prompt.promptId === prompt.promptId && existing.delivered) {
    return
  }
  if (existing?.prompt.promptId !== prompt.promptId) {
    clearWeComPromptRetryState(ctx, externalId)
    const takesWords =
      prompt.kind === 'unsupported' ? prompt.byReply === true : prompt.options.length === 0
    ctx.pendingPrompts.set(externalId, {
      prompt,
      raisedAt: ctx.now(),
      options:
        prompt.kind === 'unsupported' ? [] : prompt.options.map(({ id, label }) => ({ id, label })),
      takesWords,
      delivered: false
    })
  }
  const sent = await sendMarkdownWeCom(
    transport,
    target.chatId,
    target.kind,
    formatWeComPromptText(prompt)
  )
  if (sent) {
    const current = ctx.pendingPrompts.get(externalId)
    if (current?.prompt.promptId === prompt.promptId) {
      current.delivered = true
      ctx.seam()?.promptShown({ source: 'wecom', externalId }, prompt.promptId)
    }
    ctx.retries.delete(promptKey)
    clearTimeout(ctx.timers.get(promptKey))
    ctx.timers.delete(promptKey)
    return
  }
  // Only retry while this prompt is still the conversation's open, undelivered prompt.
  const current = ctx.pendingPrompts.get(externalId)
  if (current?.prompt.promptId !== prompt.promptId || current.delivered) {
    return
  }
  const attempts = ctx.retries.get(promptKey) ?? 0
  if (attempts < 3 && !ctx.timers.has(promptKey)) {
    ctx.retries.set(promptKey, attempts + 1)
    ctx.timers.set(
      promptKey,
      setTimeout(() => {
        ctx.timers.delete(promptKey)
        const pending = ctx.pendingPrompts.get(externalId)
        if (pending?.prompt.promptId === prompt.promptId && !pending.delivered) {
          void publishWeComPrompt(ctx, externalId, pending.prompt)
        }
      }, 3_000)
    )
  }
}
