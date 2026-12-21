import type { AutomationUsageClient } from '#shared/backend/backend-service-contract'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { CHAT_RESPONSE_LEDGER_STARTED_AT, sumChatResponseUsage } from './chat-response-usage-ledger'
import {
  readAntigravityTurnUsage,
  readAntigravityWindowUsage
} from './antigravity-transcript-usage'
import {
  chatProviderSessionIds,
  knownUsage,
  unavailableAgentUsage,
  windowEnd,
  type AgentWindowUsageInput
} from './agent-window-usage-core'

export { unavailableAgentUsage, type AgentWindowUsageInput }

/** The usage stores Orca reads a run's tokens from, by provider. */
export type AgentUsageClients = {
  claudeUsage: AutomationUsageClient | null
  codexUsage: AutomationUsageClient | null
}

export function agentUsageProvider(
  agentId: string | null | undefined
): AutomationRunUsage['provider'] {
  return agentId === 'claude' ||
    agentId === 'codex' ||
    agentId === 'grok' ||
    agentId === 'antigravity'
    ? agentId
    : null
}

/** When the chat was created, from its record on this host. */
export function chatCreatedAt(chatSessionId: string | null | undefined): number | null {
  return chatSessionId
    ? (readAgentSessionRecordStore()?.getRecord(chatSessionId)?.createdAt ?? null)
    : null
}

/** The agent a chat runs, from its record on this host. */
export function chatProvider(chatSessionId: string | null | undefined): string | null {
  return chatSessionId
    ? (readAgentSessionRecordStore()?.getRecord(chatSessionId)?.provider ?? null)
    : null
}

/** A chat's provider-native session id (Claude's session id, Codex's thread id), when it runs that provider. */
export function chatProviderSessionId(
  chatSessionId: string | null | undefined,
  provider: AutomationRunUsage['provider']
): string | null {
  if (!chatSessionId || !provider) {
    return null
  }
  const record = readAgentSessionRecordStore()?.getRecord(chatSessionId)
  if (record?.provider !== provider) {
    return null
  }
  return agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.nativeId ?? null
}

const PROVIDER_LABEL = { claude: 'Claude', codex: 'Codex' } as const

/** Sums the live per-response usage Orca kept for these provider sessions (Grok's chats, and Claude
 *  and Codex bot chats); unknown when it saw none. */
function ledgerWindowUsage(
  provider: 'claude' | 'codex' | 'grok',
  ids: readonly string[],
  from: number,
  to: number
): AutomationRunUsage {
  const sum = sumChatResponseUsage(ids, from, to)
  if (!sum.complete) {
    return unavailableAgentUsage(
      Date.now(),
      provider,
      'no_matching_session',
      'Orca kept too many responses to hold all of this window.'
    )
  }
  if (sum.responses === 0) {
    return unavailableAgentUsage(
      Date.now(),
      provider,
      'no_matching_session',
      'Orca saw no responses in this window (it keeps them only while it runs).'
    )
  }
  // The last session with a response in this window, not the chain's last link.
  const contributing = ids.findLast((id) => sumChatResponseUsage([id], from, to).responses > 0)
  return knownUsage(provider, null, contributing ?? null, {
    input: sum.inputTokens,
    cacheRead: sum.cacheReadInputTokens,
    cacheWrite: provider === 'codex' ? null : sum.cacheCreationInputTokens,
    output: sum.outputTokens
  })
}

/** Grok reports each response's usage only on its chat stream, which Orca keeps while it runs. */
function grokWindowUsage(input: AgentWindowUsageInput): AutomationRunUsage {
  const ids = chatProviderSessionIds(input.chatSessionId, 'grok')
  if (ids.length === 0 || input.startedAt === null || input.completedAt === null) {
    return unavailableAgentUsage(
      Date.now(),
      'grok',
      'no_matching_session',
      'Grok reports token usage only in Orca chats; its terminal sessions keep none.'
    )
  }
  // Responses from before this process started are gone, so such a window would read short.
  if (input.startedAt < CHAT_RESPONSE_LEDGER_STARTED_AT) {
    return unavailableAgentUsage(
      Date.now(),
      'grok',
      'no_matching_session',
      'This window began before Orca started, and Grok responses are kept only while Orca runs.'
    )
  }
  return ledgerWindowUsage('grok', ids, input.startedAt, windowEnd(input, input.completedAt))
}

/** Antigravity writes each step's tokens to the conversation's transcript. */
async function antigravityTranscriptWindowUsage(
  chat: AgentSessionConversationView,
  ids: readonly string[],
  from: number,
  to: number,
  /** A run's window, or one of a chat's back-to-back turns, whose steps each count once. */
  kind: 'run' | 'turn' = 'run'
): Promise<AutomationRunUsage> {
  const sums = await Promise.all(
    ids.map((id) =>
      (kind === 'turn'
        ? readAntigravityTurnUsage(chat, id, from, to)
        : readAntigravityWindowUsage(chat, id, from, to)
      ).catch(() => 'failed' as const)
    )
  )
  // A transcript that could not be read may hold steps, so the run stays retryable.
  if (sums.includes('failed')) {
    return unavailableAgentUsage(
      Date.now(),
      'antigravity',
      'scan_failed',
      'An Antigravity transcript could not be read for this window.'
    )
  }
  if (sums.some((sum) => sum && sum !== 'failed' && sum.firstSecondSkipped)) {
    return unavailableAgentUsage(
      Date.now(),
      'antigravity',
      'ambiguous_session',
      "A step in this turn's first second may be the previous turn's, so its tokens can't be told apart."
    )
  }
  // Keep each sum beside its conversation so the result names one that wrote steps.
  const found = ids.flatMap((id, index) => {
    const sum = sums[index]
    return sum && sum !== 'failed' && sum.steps > 0 ? [{ id, sum }] : []
  })
  if (found.length === 0) {
    return unavailableAgentUsage(
      Date.now(),
      'antigravity',
      'no_matching_session',
      'No Antigravity transcript steps matched this window.'
    )
  }
  const last = found.at(-1)
  return knownUsage('antigravity', last?.sum.model ?? null, last?.id ?? null, {
    input: found.reduce((total, { sum }) => total + sum.inputTokens, 0),
    cacheRead: found.reduce((total, { sum }) => total + sum.cacheReadTokens, 0),
    // agy has no cache-write meter.
    cacheWrite: null,
    output: found.reduce((total, { sum }) => total + sum.outputTokens, 0)
  })
}

async function antigravityWindowUsage(input: AgentWindowUsageInput): Promise<AutomationRunUsage> {
  const ids = chatProviderSessionIds(input.chatSessionId, 'antigravity')
  const chat = input.chatSessionId
    ? readAgentSessionRecordStore()?.getRecord(input.chatSessionId)
    : null
  const { startedAt, completedAt } = input
  if (!chat || ids.length === 0 || startedAt === null || completedAt === null) {
    return unavailableAgentUsage(
      Date.now(),
      'antigravity',
      'no_matching_session',
      'Antigravity usage is read for Orca chats only; a terminal run names no conversation.'
    )
  }
  // agy stamps whole seconds: wait out the second the window is still open in so its steps count,
  // then end before the read's own second to keep a follow-up's steps out.
  // A second two runs share is the later one's, whose window opens at its start.
  const end = windowEnd(
    typeof input.nextStartedAt === 'number'
      ? { ...input, nextStartedAt: Math.floor(input.nextStartedAt / 1000) * 1000 }
      : input,
    completedAt
  )
  const openSecondEnd = Math.floor(Date.now() / 1000) * 1000 + 1000
  while (end >= openSecondEnd - 1000 && Date.now() < openSecondEnd) {
    await new Promise((resolve) => setTimeout(resolve, openSecondEnd - Date.now()))
  }
  const to = Math.min(end, Math.floor(Date.now() / 1000) * 1000 - 1)
  return antigravityTranscriptWindowUsage(chat, ids, startedAt, to)
}

/** One chat turn's tokens: each provider's per-response meter, kept live or in agy's transcript.
 *  The provider and its session ids are the ones the turn ran on, read when it ended. */
export async function collectChatTurnUsage(
  record: AgentSessionConversationView,
  provider: NonNullable<AutomationRunUsage['provider']>,
  ids: readonly string[],
  from: number,
  to: number
): Promise<AutomationRunUsage> {
  // A chat's turns are back to back: a step belongs to the turn whose window holds its stamp.
  return provider === 'antigravity'
    ? antigravityTranscriptWindowUsage(record, ids, from, to, 'turn')
    : ledgerWindowUsage(provider, ids, from, to)
}

/** One agent's tokens over a time window of its session, from the provider's usage records. */
export async function collectAgentWindowUsage(
  agentId: string | null | undefined,
  input: AgentWindowUsageInput,
  clients: AgentUsageClients
): Promise<AutomationRunUsage> {
  const provider = agentUsageProvider(agentId)
  if (!provider) {
    return unavailableAgentUsage(
      Date.now(),
      null,
      'provider_unsupported',
      'This agent does not report usage to Orca yet.'
    )
  }
  if (provider === 'grok') {
    return grokWindowUsage(input)
  }
  if (provider === 'antigravity') {
    return antigravityWindowUsage(input)
  }
  const client = provider === 'claude' ? clients.claudeUsage : clients.codexUsage
  const label = PROVIDER_LABEL[provider]
  if (!client) {
    return unavailableAgentUsage(
      Date.now(),
      provider,
      'scan_failed',
      `${label} usage store is unavailable.`
    )
  }
  // Read before the backend wait: a later turn of the chat must not enter this run's window.
  const live = liveChatWindowUsage(provider, input)
  const usage = await client
    .getAutomationRunUsage(input)
    .catch(() =>
      unavailableAgentUsage(
        Date.now(),
        provider,
        'scan_failed',
        `${label} usage was unavailable when this run finished.`
      )
    )
  if (usage.unavailableReason !== 'usage_not_enabled') {
    return usage
  }
  return live?.status === 'known' ? live : usage
}

/** With usage tracking off, a chat run's tokens from the per-response meters Orca kept while it ran,
 *  as bot chat turns read them; null when the run was no chat or began before Orca started. */
function liveChatWindowUsage(
  provider: 'claude' | 'codex',
  input: AgentWindowUsageInput
): AutomationRunUsage | null {
  const ids = chatProviderSessionIds(input.chatSessionId, provider)
  const { startedAt, completedAt } = input
  if (
    ids.length === 0 ||
    startedAt === null ||
    completedAt === null ||
    startedAt < CHAT_RESPONSE_LEDGER_STARTED_AT
  ) {
    return null
  }
  return ledgerWindowUsage(provider, ids, startedAt, windowEnd(input, completedAt))
}
