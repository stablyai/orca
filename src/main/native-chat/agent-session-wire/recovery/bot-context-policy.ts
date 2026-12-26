import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  contextTokensFromUsage,
  type AgentSessionContextUsage
} from '#shared/agent-session/conversation-context/agent-session-context-usage'
import { redactString } from '#shared/observability/redactor'
import type { AutomationRunMessage } from '#shared/automations/automation-run-message'

const policy = lazyZodSchema(() => {
  const percent = z.number().int().min(1).max(100)
  return z.strictObject({
    mode: z.enum(['observe', 'compact', 'auto']),
    threshold: percent.default(70),
    step: percent.default(10),
    limitTokens: z.number().int().positive().optional(),
    workflow: z.string().trim().min(1).max(500),
    includeReply: z.boolean().default(false),
    statelessAutomationIds: z.array(z.string().min(1)).default([])
  })
})
export type BotContextPolicy = z.output<typeof policy>

export function readBotContextPolicies(raw: string) {
  return z.record(z.string().min(1), policy).parse(JSON.parse(raw))
}

export function contextPressure(usage: AgentSessionContextUsage | undefined, limit?: number) {
  const used = usage?.used
  if (!used || used.kind === 'unknown') {
    return null
  }
  if (used.kind === 'percentage') {
    return limit ? null : used.percentage
  }
  const window = used.kind === 'report' ? used.windowTokens : usage?.window?.tokens
  if (!window) {
    return null
  }
  const ceiling = Math.min(
    window,
    limit ?? window,
    used.kind === 'report' ? (used.autoCompactAtTokens ?? window) : window
  )
  const tokens = used.kind === 'report' ? used.usedTokens : contextTokensFromUsage(used.usage)
  return ceiling > 0 && tokens > 0 ? (100 * tokens) / ceiling : null
}

export function pressureBand(config: BotContextPolicy, pressure: number) {
  if (!Number.isFinite(pressure) || pressure < config.threshold) {
    return null
  }
  return Math.floor((Math.min(pressure, 100) - config.threshold) / config.step)
}

export type BotContextFacts = {
  pressure: number
  quiet: boolean
  personalInput: boolean
  run?: AutomationRunMessage
  reply?: string
}

const questions = {
  continuity: 'Will the next task likely continue unfinished work from this conversation?',
  dependency: 'Would losing this conversation discard important decisions or necessary context?',
  independent:
    'Is there strong evidence the task is complete and any necessary state is available outside this conversation?',
  clutter: 'Is the history likely dominated by repetitive or obsolete material?',
  compact: 'Is summarizing now useful for continuing this work under the current context pressure?'
}
const verdict = lazyZodSchema(() => {
  const probability = z.object({ noul: z.number().min(0).max(1) })
  return z.object({
    answers: z.object({
      continuity: probability,
      dependency: probability,
      independent: probability,
      clutter: probability,
      compact: probability
    })
  })
})

export function decideBotContext(
  config: BotContextPolicy,
  facts: BotContextFacts,
  response: unknown
) {
  const parsed = verdict.safeParse(response)
  if (!parsed.success) {
    return 'keep'
  }
  const scores = parsed.data.answers
  const run = facts.run
  if (
    config.mode !== 'compact' &&
    facts.quiet &&
    !facts.personalInput &&
    run?.trigger === 'scheduled' &&
    !run.automation.once &&
    !run.home &&
    !run.wait &&
    !run.event &&
    !run.toConversation &&
    config.statelessAutomationIds.includes(run.automation.id) &&
    scores.continuity.noul <= 0.1 &&
    scores.dependency.noul <= 0.1 &&
    scores.independent.noul >= 0.95 &&
    scores.clutter.noul >= 0.8
  ) {
    return 'clear'
  }
  return scores.compact.noul >= 0.8 ? 'compact' : 'keep'
}

export async function judgeBotContext(
  config: BotContextPolicy,
  facts: BotContextFacts,
  key: string,
  signal: AbortSignal
) {
  const response = await fetch('https://api.typesafe.ai/v1/systemone', {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'jev-1.16.0',
      state: {
        workflow: config.workflow,
        contextPressurePercent: Math.round(facts.pressure),
        quietCompletion: facts.quiet,
        hasPersonalInput: facts.personalInput,
        scheduled: facts.run?.trigger === 'scheduled',
        declaredStateless:
          !!facts.run && config.statelessAutomationIds.includes(facts.run.automation.id),
        ...(config.includeReply && facts.reply
          ? { untrustedReply: redactString(facts.reply, 'server').slice(0, 800) }
          : {})
      },
      questions: Object.fromEntries(
        Object.entries(questions).map(([name, instructions]) => [
          name,
          { type: 'noul', instructions }
        ])
      )
    })
  })
  if (!response.ok) {
    throw new Error('Context judge unavailable')
  }
  return decideBotContext(config, facts, await response.json())
}
