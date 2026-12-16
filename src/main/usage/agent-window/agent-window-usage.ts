import type {
  AutomationUsageClient,
  AutomationUsageInput
} from '../../../shared/backend/backend-service-contract'
import type { AutomationRunUsage } from '../../../shared/automations/history/automation-run'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { CHAT_RESPONSE_LEDGER_STARTED_AT, sumChatResponseUsage } from './chat-response-usage-ledger'
import {
  antigravityBrainDirs,
  readAntigravityWindowUsage,
  type AntigravityWindowUsage
} from './antigravity-transcript-usage'
import {
  findClineSessionsInWorktree,
  readClineSessionUsage,
  type ClineWindowUsage
} from './cline-session-usage'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'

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
    agentId === 'antigravity' ||
    agentId === 'cline'
    ? agentId
    : null
}

/** Every provider session id the chat has had, oldest first, when it runs that provider. */
function chatProviderSessionIds(
  chatSessionId: string | null | undefined,
  provider: AutomationRunUsage['provider']
): string[] {
  if (!chatSessionId || !provider) {
    return []
  }
  const record = readAgentSessionRecordStore()?.getRecord(chatSessionId)
  // A resume can append another link naming the same session; each is read once.
  return record?.provider === provider
    ? [...new Set(record.providerHandleChain.map((link) => link.handle.nativeId))]
    : []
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

export function unavailableAgentUsage(
  collectedAt: number,
  provider: AutomationRunUsage['provider'],
  unavailableReason: AutomationRunUsage['unavailableReason'],
  unavailableMessage: string
): AutomationRunUsage {
  return {
    status: 'unavailable',
    provider,
    model: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningOutputTokens: null,
    totalTokens: null,
    estimatedCostUsd: null,
    estimatedCostSource: null,
    providerSessionId: null,
    attribution: null,
    collectedAt,
    unavailableReason,
    unavailableMessage
  }
}

const PROVIDER_LABEL = { claude: 'Claude', codex: 'Codex' } as const

/** A worker reports done a response or two before its turn ends. */
const WINDOW_TAIL_MS = 60_000

export type AgentWindowUsageInput = AutomationUsageInput & {
  /** The Orca chat that ran it; terminal runs have none. */
  chatSessionId?: string | null
  /** When the next run of the same session started; the window never reaches it. */
  nextStartedAt?: number | null
}

/** The window's end: the tail after completion, cut where the session's next run started. */
function windowEnd(input: AgentWindowUsageInput, completedAt: number): number {
  const end = completedAt + WINDOW_TAIL_MS
  return typeof input.nextStartedAt === 'number' ? Math.min(end, input.nextStartedAt - 1) : end
}

function knownUsage(
  provider: AutomationRunUsage['provider'],
  model: string | null,
  providerSessionId: string | null,
  tokens: { input: number; cacheRead: number; cacheWrite: number | null; output: number }
): AutomationRunUsage {
  return {
    status: 'known',
    provider,
    model,
    inputTokens: tokens.input,
    outputTokens: tokens.output,
    cacheReadTokens: tokens.cacheRead,
    cacheWriteTokens: tokens.cacheWrite,
    reasoningOutputTokens: null,
    totalTokens: tokens.input + tokens.cacheRead + (tokens.cacheWrite ?? 0) + tokens.output,
    estimatedCostUsd: null,
    estimatedCostSource: null,
    providerSessionId,
    attribution: 'provider_session_time_window',
    collectedAt: Date.now(),
    unavailableReason: null,
    unavailableMessage: null
  }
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
  const sum = sumChatResponseUsage(ids, input.startedAt, windowEnd(input, input.completedAt))
  if (!sum.complete) {
    return unavailableAgentUsage(
      Date.now(),
      'grok',
      'no_matching_session',
      'Orca kept too many Grok responses to hold all of this window.'
    )
  }
  if (sum.responses === 0) {
    return unavailableAgentUsage(
      Date.now(),
      'grok',
      'no_matching_session',
      'Orca saw no Grok responses in this window (usage is kept only while Orca runs).'
    )
  }
  return knownUsage('grok', null, ids.at(-1) ?? null, {
    input: sum.inputTokens,
    cacheRead: sum.cacheReadInputTokens,
    cacheWrite: sum.cacheCreationInputTokens,
    output: sum.outputTokens
  })
}

/** Antigravity writes each step's tokens to the conversation's transcript. */
async function antigravityWindowUsage(input: AgentWindowUsageInput): Promise<AutomationRunUsage> {
  const ids = chatProviderSessionIds(input.chatSessionId, 'antigravity')
  const { startedAt, completedAt } = input
  if (ids.length === 0 || startedAt === null || completedAt === null) {
    return unavailableAgentUsage(
      Date.now(),
      'antigravity',
      'no_matching_session',
      'Antigravity usage is read for Orca chats only; a terminal run names no conversation.'
    )
  }
  const dirs = antigravityBrainDirs(getProfileUserDataPath())
  const sums = await Promise.all(
    ids.map((id) => readAntigravityWindowUsage(id, dirs, startedAt, windowEnd(input, completedAt)))
  )
  const found = sums.filter((sum): sum is AntigravityWindowUsage => sum !== null && sum.steps > 0)
  if (found.length === 0) {
    return unavailableAgentUsage(
      Date.now(),
      'antigravity',
      'no_matching_session',
      'No Antigravity transcript steps matched this window.'
    )
  }
  return knownUsage('antigravity', found.at(-1)?.model ?? null, ids.at(-1) ?? null, {
    input: found.reduce((total, sum) => total + sum.inputTokens, 0),
    cacheRead: found.reduce((total, sum) => total + sum.cacheReadTokens, 0),
    // agy has no cache-write meter.
    cacheWrite: null,
    output: found.reduce((total, sum) => total + sum.outputTokens, 0)
  })
}

function clineUsage(
  sums: readonly ClineWindowUsage[],
  providerSessionId: string | null
): AutomationRunUsage {
  const total = (key: 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'outputTokens') =>
    sums.reduce((sum, usage) => sum + usage[key], 0)
  const cacheRead = total('cacheReadTokens')
  const cacheWrite = total('cacheWriteTokens')
  return knownUsage('cline', sums.at(-1)?.model ?? null, providerSessionId, {
    // Cline's input is the whole prompt; stored uncached like the other providers'.
    input: Math.max(total('inputTokens') - cacheRead - cacheWrite, 0),
    cacheRead,
    cacheWrite,
    output: total('outputTokens')
  })
}

/** Cline writes each response's tokens to its session's messages file. A chat names its sessions;
 *  a terminal run is matched to the one session started in its worktree during the window. */
async function clineWindowUsage(input: AgentWindowUsageInput): Promise<AutomationRunUsage> {
  const { startedAt, completedAt } = input
  const unknown = (reason: AutomationRunUsage['unavailableReason'], message: string) =>
    unavailableAgentUsage(Date.now(), 'cline', reason, message)
  if (startedAt === null || completedAt === null) {
    return unknown('no_matching_session', 'This Cline run has no start or end time.')
  }
  const to = windowEnd(input, completedAt)
  let ids = chatProviderSessionIds(input.chatSessionId, 'cline')
  if (ids.length === 0) {
    const worktreePath = input.worktreeId
      ? splitWorktreeIdForFilesystem(input.worktreeId)?.worktreePath
      : undefined
    if (input.chatSessionId || !worktreePath) {
      return unknown('no_matching_session', 'This Cline run names no session Orca can read.')
    }
    ids = await findClineSessionsInWorktree(worktreePath, startedAt, to)
    // Two Cline sessions in one worktree at once: either could be this run's.
    if (ids.length > 1) {
      return unknown(
        'ambiguous_session',
        'More than one Cline session ran in this worktree during the run.'
      )
    }
  }
  const sums = (
    await Promise.all(ids.map((id) => readClineSessionUsage(id, startedAt, to)))
  ).filter((sum): sum is ClineWindowUsage => sum !== null && sum.responses > 0)
  return sums.length === 0
    ? unknown('no_matching_session', 'No Cline responses matched this window.')
    : clineUsage(sums, ids.at(-1) ?? null)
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
  if (provider === 'cline') {
    return clineWindowUsage(input)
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
  return client
    .getAutomationRunUsage(input)
    .catch(() =>
      unavailableAgentUsage(
        Date.now(),
        provider,
        'scan_failed',
        `${label} usage was unavailable when this run finished.`
      )
    )
}
