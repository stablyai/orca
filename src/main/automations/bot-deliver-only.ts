// Deliver-only bot automation execution (#70732): posts precheck stdout directly to the
// automation's fixed destination without starting an agent turn or exposing tokens to scripts.

import { createHash } from 'node:crypto'
import type {
  Automation,
  AutomationBotTarget
} from '../../shared/automations/automation-definition'
import {
  DELIVER_ONLY_DEDUP_WINDOW_MS,
  DELIVER_ONLY_RATE_WINDOW_MS,
  deliverOnlyValidationError,
  effectiveDeliverOnlyMaxLength,
  effectiveDeliverOnlyMaxPerHour,
  sanitizeDeliverOnlyText
} from '../../shared/automations/deliver-only'
import type {
  AutomationPrecheckResult,
  AutomationRun,
  AutomationRunOutputSnapshot
} from '../../shared/automations/history/automation-run'
import type { AutomationRunFailure } from '../../shared/automations/history/automation-run-failure-copy'
import type { Bot } from '../../shared/bot-types'
import { botHome, type BotHomeOf } from '../../shared/bots/bot-home-of'
import { orcaCloudNeedsSignIn } from '../../shared/bots/host-orca-sign-in'
import {
  CONNECTOR_CLIENT_LIMITS,
  type ConnectorBotPostAnswer
} from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorResult } from '../connector-cloud/connector-cloud-request'
import type { ConnectorBotPostBody } from '../connector-cloud/connector-replies'
import { capAnswer } from '../connector-cloud/connector-snapshot'
import {
  postToOwner,
  type PostToOwnerInput,
  type PostToOwnerResult
} from '../local-connectors/post-to-owner'
import { writeStructuredAgentSessionSilentNotice } from '../native-chat/agent-session-wire/structured-agent-session-silent-notice'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { requireStructuredHost, runtimeBotChats } from '../bots/bot-chat-session'
import { automationHome } from '../bots/bot-conversation-acts-for'
import { resultPlaceValue } from './bot-automation-place-refs'

export type BotDeliverOnlyDependencies = {
  listRuns(automationId: string): readonly AutomationRun[]
  deliverToHomeChat(
    bot: Bot,
    home: BotHomeOf,
    input: { id: string; text: string; label: string; isOpen?: () => boolean }
  ): Promise<{ deduped: boolean; aborted?: boolean }>
  homeOf(bot: Bot, target: AutomationBotTarget | undefined): BotHomeOf
  postAsBot(
    bot: Bot,
    body: ConnectorBotPostBody
  ): Promise<ConnectorResult<ConnectorBotPostAnswer>> | null
  cloudSignedOut(): boolean
  postToOwner?(input: PostToOwnerInput): Promise<PostToOwnerResult>
  now?: () => number
}

export type BotDeliverOnlyRequest = {
  automation: Pick<Automation, 'id' | 'name' | 'precheck' | 'bot'>
  run: Pick<AutomationRun, 'id' | 'createdAt' | 'dispatchedAt'>
  bot: Bot
  precheckResult: AutomationPrecheckResult
  isOpen?: () => boolean
}

export type BotDeliverOnlyOutcome =
  | {
      outcome: 'completed'
      outputSnapshot: AutomationRunOutputSnapshot | null
      deduped: boolean
      deliverOnlyHash: string | null
    }
  | {
      outcome: 'failed'
      error: string
      refusal?: AutomationRunFailure
      allowFallback: boolean
      outputSnapshot: AutomationRunOutputSnapshot | null
    }

function fixedDestinationKey(
  resultsTo: AutomationBotTarget['resultsTo'],
  bot?: Pick<Bot, 'id' | 'chatSessionId' | 'shares'>,
  home: BotHomeOf = 'owner'
): string {
  if (resultsTo === 'chat') {
    if (!bot) {
      return 'chat'
    }
    const homeKey = home === 'owner' ? 'owner' : `teammate:${home.accountId}`
    return `chat:${bot.id}:${homeKey}:${botHome(bot, home) ?? ''}`
  }
  if (typeof resultsTo === 'string') {
    return bot ? `${resultsTo}:${bot.id}` : resultsTo
  }
  if ('channel' in resultsTo) {
    return `channel:${resultsTo.ref ?? resultsTo.channel}`
  }
  return `linear:${resultsTo.ref ?? resultsTo.linearIssue}`
}

export function deliverOnlyContentHash(
  resultsTo: AutomationBotTarget['resultsTo'],
  text: string,
  bot?: Pick<Bot, 'id' | 'chatSessionId' | 'shares'>,
  home: BotHomeOf = 'owner'
): string {
  return createHash('sha256')
    .update(`${fixedDestinationKey(resultsTo, bot, home)}\0${text}`)
    .digest('hex')
}

export function deliverOnlyPostId(automationId: string, runId: string): string {
  return `deliver-only:${automationId}:${runId}`
}

/** Executes a deliver-only bot automation without launching an agent or model turn. */
export async function executeDeliverOnlyAutomation(
  deps: BotDeliverOnlyDependencies,
  request: BotDeliverOnlyRequest
): Promise<BotDeliverOnlyOutcome> {
  const { automation, run, bot, precheckResult } = request
  const target = automation.bot
  const config = target?.deliverOnly
  const fail = (
    error: string,
    allowFallback = false,
    outputSnapshot: AutomationRunOutputSnapshot | null = null
  ): BotDeliverOnlyOutcome => ({ outcome: 'failed', error, allowFallback, outputSnapshot })
  if (!target || !config?.enabled) {
    return fail('Deliver-only mode is not enabled for this automation.')
  }
  const validationError = deliverOnlyValidationError({
    deliverOnly: config,
    resultsTo: target.resultsTo,
    hasPrecheck: Boolean(automation.precheck)
  })
  if (validationError) {
    return fail(validationError)
  }
  const now = deps.now?.() ?? Date.now()
  const maxLength = effectiveDeliverOnlyMaxLength(config)
  if (precheckResult.stdoutTruncated) {
    return fail(
      `Deliver-only precheck output was truncated and exceeds the maximum length (${maxLength} characters).`
    )
  }
  const text = sanitizeDeliverOnlyText(precheckResult.stdout)
  if (!text) {
    return { outcome: 'completed', outputSnapshot: null, deduped: false, deliverOnlyHash: null }
  }
  if (text.length > maxLength) {
    return fail(
      `Deliver-only message length (${text.length}) exceeds limit (${maxLength} characters).`
    )
  }
  const maxPerHour = effectiveDeliverOnlyMaxPerHour(config)
  const history = deps.listRuns(automation.id)
  const home = deps.homeOf(bot, target)
  const deliveryHash = deliverOnlyContentHash(target.resultsTo, text, bot, home)
  const dedupCutoff = now - DELIVER_ONLY_DEDUP_WINDOW_MS
  const duplicate = history.find(
    (entry) =>
      entry.id !== run.id &&
      entry.status === 'completed' &&
      entry.deliverOnlyDeduped !== true &&
      entry.deliverOnlyHash === deliveryHash &&
      (entry.dispatchedAt ?? entry.createdAt) >= dedupCutoff
  )
  if (duplicate) {
    return {
      outcome: 'completed',
      outputSnapshot: null,
      deduped: true,
      deliverOnlyHash: deliveryHash
    }
  }
  const rateCutoff = now - DELIVER_ONLY_RATE_WINDOW_MS
  const recentDeliveries = history.filter(
    (entry) =>
      entry.id !== run.id &&
      entry.status === 'completed' &&
      entry.chatSessionId === null &&
      entry.deliverOnlyHash !== undefined &&
      entry.deliverOnlyDeduped !== true &&
      (entry.dispatchedAt ?? entry.createdAt) >= rateCutoff
  )
  if (recentDeliveries.length >= maxPerHour) {
    return fail(`Deliver-only rate limit reached (${maxPerHour} deliveries per hour).`)
  }
  const outputSnapshot: AutomationRunOutputSnapshot = {
    format: 'plain_text',
    content: text,
    capturedAt: now,
    truncated: false
  }
  const postId = deliverOnlyPostId(automation.id, run.id)
  const allowFallback = config.fallbackToAgent === true
  const { resultsTo } = target

  if (resultsTo === 'chat') {
    try {
      const delivered = await deps.deliverToHomeChat(bot, home, {
        id: postId,
        text,
        label: automation.name,
        isOpen: request.isOpen
      })
      if (delivered.aborted) {
        return fail('Automation dispatch was cancelled before delivery.')
      }
      return {
        outcome: 'completed',
        outputSnapshot,
        deduped: delivered.deduped,
        deliverOnlyHash: deliveryHash
      }
    } catch (error) {
      return fail(
        error instanceof Error
          ? `Could not deliver to ${bot.name}'s Chat: ${error.message}`
          : `Could not deliver to ${bot.name}'s Chat.`,
        allowFallback,
        outputSnapshot
      )
    }
  }

  const capped = capAnswer(text, CONNECTOR_CLIENT_LIMITS.maxLastAssistantMessageBytes)
  if (resultsTo === 'owner') {
    const posted = await deps.postToOwner?.({ botId: bot.id, postId, text: capped })
    return posted?.ok
      ? { outcome: 'completed', outputSnapshot, deduped: false, deliverOnlyHash: deliveryHash }
      : fail(
          posted?.message || 'Could not deliver message to owner DM.',
          allowFallback,
          outputSnapshot
        )
  }

  if (typeof resultsTo !== 'object') {
    return fail('Unsupported deliver-only destination.')
  }

  if (deps.cloudSignedOut()) {
    return fail(
      `Not posted to ${'channel' in resultsTo ? 'Slack' : 'Linear'}: this computer isn't signed in to Orca Cloud.`,
      allowFallback,
      outputSnapshot
    )
  }

  const place = resultPlaceValue(resultsTo)
  const turnFor =
    'channel' in resultsTo
      ? deps.homeOf(bot, target) === 'owner'
        ? ('owner' as const)
        : ('someone_else' as const)
      : undefined
  const posted = await deps.postAsBot(
    bot,
    resultsTo.ref
      ? { postId, ref: resultsTo.ref, text: capped, ...(turnFor ? { turnFor } : {}) }
      : 'channel' in resultsTo
        ? { postId, channelId: place, text: capped, ...(turnFor ? { turnFor } : {}) }
        : { postId, issue: place, text: capped }
  )
  if (!posted?.ok) {
    return fail(
      posted
        ? `Could not post deliver-only message to ${'channel' in resultsTo ? 'Slack' : 'Linear'}.`
        : "Orca Cloud isn't connected, so the message wasn't posted.",
      allowFallback,
      outputSnapshot
    )
  }
  return { outcome: 'completed', outputSnapshot, deduped: false, deliverOnlyHash: deliveryHash }
}

export function runtimeBotDeliverOnlyDependencies(
  runtime: OrcaRuntimeService
): BotDeliverOnlyDependencies {
  const chats = runtimeBotChats(runtime)
  return {
    listRuns: (automationId) => runtime.listAutomationRuns(automationId),
    deliverToHomeChat: async (bot, home, input) => {
      const host = await requireStructuredHost(runtime)
      if (input.isOpen && !input.isOpen()) {
        return { deduped: false, aborted: true }
      }
      const sessionId = await chats.ensure(bot.id, home)
      if (input.isOpen && !input.isOpen()) {
        return { deduped: false, aborted: true }
      }
      const result = await writeStructuredAgentSessionSilentNotice(host, sessionId, {
        id: input.id,
        role: 'bot',
        text: input.text,
        label: input.label
      })
      return { deduped: result.deduped }
    },
    homeOf: (bot, target) => automationHome(runtime, bot, target),
    postAsBot: (bot, body) => runtime.getConnectorCloud()?.postAsBot(bot.id, body) ?? null,
    cloudSignedOut: () => orcaCloudNeedsSignIn(runtime.getConnectorCloud()?.status()),
    postToOwner: (input) => postToOwner(runtime, input)
  }
}
