import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isLiveChildWork } from '#shared/agent-status/child-work/agent-status-child-work-liveness'
import {
  isFinalAutomationRunStatus,
  type AutomationRunWaiting,
  type ReadonlyAutomationRun
} from '#shared/automations/history/automation-run'
import type {
  RuntimeTerminalInteractiveWait,
  RuntimeTerminalWaitBlockedReason
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { WORKER_MODEL_WAIT_MS } from '../../runtime/orchestration/workers/turn-stops/worker-model-wait-report'

const WAITING_WHAT_MAX_CHARS = 160
const CHAT_WORK_READ_TIMEOUT_MS = 2_000

const TERMINAL_PERMISSION_REASONS: ReadonlySet<RuntimeTerminalWaitBlockedReason> = new Set([
  'agent-approval-prompt',
  'agent-trust-workspace',
  'codex-trust-workspace',
  'agent-hooks-review-prompt',
  'codex-hooks-review-prompt'
])

export type AutomationRunWaitingChatHost = {
  currentWork(
    sessionId: string,
    options?: { signal?: AbortSignal }
  ): Promise<{
    actionablePrompts(): readonly AgentJournalRenderItem[]
    working(): boolean
  } | null>
  journalReads?(sessionId: string): Promise<{ lastActivityAt(): Promise<number> }>
  readStatusSummary?(
    sessionId: string
  ): Pick<AgentSessionStatusSummary, 'updatedAt' | 'backgroundTasks' | 'children'> | undefined
}

export type AutomationRunWaitingTerminals = {
  parts: {
    records: { getTerminalHandleForPaneKey(paneKey: string): string | null }
    input: {
      getTerminalInteractiveWait(
        handle: string
      ): Promise<RuntimeTerminalInteractiveWait | null | undefined>
    }
  }
}

export type AutomationRunWaitingDeps = {
  terminals?: AutomationRunWaitingTerminals
  getChatHost?: () => AutomationRunWaitingChatHost | null
  now?: () => number
  quietMs?: number
}

function cleanWhat(value: string | undefined): string | undefined {
  if (!value) {
    return undefined
  }
  const normalized = value.replaceAll(/\s+/g, ' ').trim()
  return normalized ? ellipsizeCodeUnits(normalized, WAITING_WHAT_MAX_CHARS) : undefined
}

function waitingFromPrompt(prompt: AgentJournalRenderItem): AutomationRunWaiting | undefined {
  const { body } = prompt
  if (body.kind === 'approval') {
    const what = cleanWhat(body.title || body.displayName || body.toolName)
    return { on: 'permission', since: prompt.observedAt, ...(what ? { what } : {}) }
  }
  if (body.kind === 'question') {
    const what = cleanWhat(body.question || body.questions?.[0]?.question)
    return { on: 'question', since: prompt.observedAt, ...(what ? { what } : {}) }
  }
  return undefined
}

function hasActiveBackgroundWork(
  summary: Pick<AgentSessionStatusSummary, 'backgroundTasks' | 'children'> | undefined
): boolean {
  return Boolean(
    summary?.backgroundTasks?.some(isLiveChildWork) || summary?.children?.some(isLiveChildWork)
  )
}

async function readLastJournalActivityAt(
  host: AutomationRunWaitingChatHost,
  sessionId: string,
  summary: Pick<AgentSessionStatusSummary, 'updatedAt'> | undefined
): Promise<number> {
  if (host.journalReads) {
    try {
      const reads = await host.journalReads(sessionId)
      const at = await reads.lastActivityAt()
      if (at > 0) {
        return at
      }
    } catch {
      // Fall back to published summary / run timestamps if journal reads are unavailable.
    }
  }
  return summary?.updatedAt ?? 0
}

async function deriveChatRunWaiting(
  run: ReadonlyAutomationRun,
  deps: AutomationRunWaitingDeps
): Promise<AutomationRunWaiting | undefined> {
  if (!run.chatSessionId) {
    return undefined
  }
  const host = deps.getChatHost ? deps.getChatHost() : getStructuredAgentSessionHost()
  if (!host) {
    return undefined
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), CHAT_WORK_READ_TIMEOUT_MS)
  timeout.unref?.()
  const work = await host
    .currentWork(run.chatSessionId, { signal: controller.signal })
    .finally(() => clearTimeout(timeout))
  if (!work) {
    return undefined
  }
  const prompts = work.actionablePrompts()
  if (prompts.length > 0) {
    const chosen = prompts.find((item) => item.body.kind === 'approval') ?? prompts[0]
    return waitingFromPrompt(chosen)
  }
  if (!work.working()) {
    return undefined
  }
  const summary = host.readStatusSummary?.(run.chatSessionId)
  if (hasActiveBackgroundWork(summary)) {
    return undefined
  }
  const lastActivityAt = await readLastJournalActivityAt(host, run.chatSessionId, summary)
  const since =
    lastActivityAt > 0 ? lastActivityAt : (run.dispatchedAt ?? run.startedAt ?? run.createdAt)
  const now = deps.now ? deps.now() : Date.now()
  const quietMs = deps.quietMs ?? WORKER_MODEL_WAIT_MS
  return since > 0 && now - since >= quietMs ? { on: 'quiet', since } : undefined
}

async function deriveTerminalRunWaiting(
  run: ReadonlyAutomationRun,
  deps: AutomationRunWaitingDeps
): Promise<AutomationRunWaiting | undefined> {
  if (!run.terminalPaneKey || !deps.terminals) {
    return undefined
  }
  const handle = deps.terminals.parts.records.getTerminalHandleForPaneKey(run.terminalPaneKey)
  if (!handle) {
    return undefined
  }
  const wait = await deps.terminals.parts.input.getTerminalInteractiveWait(handle)
  if (!wait) {
    return undefined
  }
  // Hook and title waits omit `reason` and are emitted exclusively for permission waits.
  const on =
    !wait.reason || TERMINAL_PERMISSION_REASONS.has(wait.reason) ? 'permission' : 'question'
  const since = wait.since ?? run.dispatchedAt ?? run.startedAt ?? run.createdAt
  const what = cleanWhat(wait.reason)
  return { on, since, ...(what ? { what } : {}) }
}

/** Derive live wait state for a non-final run; read-only and never fails the listing. */
export async function deriveAutomationRunWaiting(
  run: ReadonlyAutomationRun,
  deps: AutomationRunWaitingDeps = {}
): Promise<AutomationRunWaiting | undefined> {
  if (isFinalAutomationRunStatus(run.status)) {
    return undefined
  }
  try {
    return run.sessionKind === 'chat'
      ? await deriveChatRunWaiting(run, deps)
      : await deriveTerminalRunWaiting(run, deps)
  } catch {
    return undefined
  }
}

export async function attachAutomationRunWaiting(
  run: ReadonlyAutomationRun,
  deps: AutomationRunWaitingDeps = {}
): Promise<ReadonlyAutomationRun> {
  if (isFinalAutomationRunStatus(run.status)) {
    return run
  }
  const waiting = await deriveAutomationRunWaiting(run, deps)
  return waiting
    ? ({ ...run, waiting } satisfies AddedReplyField<ReadonlyAutomationRun, 'waiting'>)
    : run
}

export async function attachAutomationRunsWaiting(
  runs: readonly ReadonlyAutomationRun[],
  deps: AutomationRunWaitingDeps = {}
): Promise<readonly ReadonlyAutomationRun[]> {
  if (!runs.some((run) => !isFinalAutomationRunStatus(run.status))) {
    return runs
  }
  return Promise.all(runs.map((run) => attachAutomationRunWaiting(run, deps)))
}
