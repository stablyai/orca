import { AGENT_PROMPT_EFFECT_TIMEOUT_MS } from '../../../../shared/orchestration/orchestration-timing-budgets'
import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type {
  RuntimeTerminalPromptDelivery,
  RuntimeTerminalPromptSubmit
} from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'

export const AGENT_PROMPT_HOOK_EFFECT_TIMEOUT_MS = AGENT_PROMPT_EFFECT_TIMEOUT_MS
const AGENT_PROMPT_EFFECT_POLL_MS = 50

const HOOK_OBSERVED_TURN_START_AGENTS = new Set<TerminalAgent>(['antigravity', 'codex', 'kimi'])

/** The prompt bytes are written before verification, so this only ever means "not observed". */
export const AGENT_PROMPT_STALLED_ERROR = 'agent_prompt_stalled'

export type AgentPromptLifecycle = {
  status: AgentStatus | null
  workingSequence: number
  workingStartedAt: number | null
  updatedAt: number
}

export type AgentPromptActivity = Readonly<{
  generation: number
  permissionSequence: number
  workingSequence: number
  /** Hook turn start, pinned across same-state pings and available without a window/title. */
  explicitWorkingStartedAt: number | null
  codexBrief?: { dispatchId: string; startedAt: number; lifecycleStartedAt?: number }
  /** Post-Enter pane bytes can prove delivery when no turn-start edge is observable. */
  outputSequence: number
  status: AgentStatus | null
}>

export type AgentPromptWaitTextCache = {
  outputSequence?: number
  waitText?: string
}

type HookTurnStart = {
  kind: 'hook'
  workingStartedAt: number
  codexBrief?: AgentPromptActivity['codexBrief']
}

export type AgentPromptTurnStartEvidence =
  | { kind: 'lifecycle'; workingSequence: number; hook?: HookTurnStart }
  | HookTurnStart

type AgentPromptVerificationOptions = {
  baseline: AgentPromptActivity
  readActivity: () => AgentPromptActivity
  /** Accept only a turn start reserved for this request. */
  acceptTurnStart?: (evidence: AgentPromptTurnStartEvidence) => boolean
  /** Hook evidence is valid only when the baseline was captured before this request's Enter. */
  allowHookEvidence?: boolean
  /** Existing-turn output proves legacy delivery, but not a durable new-turn receipt. */
  allowOutputEvidence?: boolean
  signal?: AbortSignal
  timeoutMs?: number
  pollMs?: number
}

export function resolveAgentPromptEffectTimeoutMs(agent: TerminalAgent | null | undefined): number {
  return agent && HOOK_OBSERVED_TURN_START_AGENTS.has(agent)
    ? AGENT_PROMPT_HOOK_EFFECT_TIMEOUT_MS
    : AGENT_PROMPT_EFFECT_TIMEOUT_MS
}

export type TerminalSendSettlementAgent = 'antigravity' | 'claude' | 'codex' | 'dsh'

export function isTerminalSendSettlementAgent(
  agent: TerminalAgent | null | undefined
): agent is TerminalSendSettlementAgent {
  // dsh's turn start arrives as its UserPromptSubmit hook or its terminal status; a brief it never takes stays unobserved.
  return agent === 'antigravity' || agent === 'claude' || agent === 'codex' || agent === 'dsh'
}

export function buildAcceptedAgentPromptDelivery(args: {
  requestId: string
  foregroundAgent: TerminalAgent | null | undefined
  launchAgent: TerminalAgent | null | undefined
  processIncarnation: string
  generation: number
  baseline: AgentPromptActivity
  submit: RuntimeTerminalPromptSubmit
}): {
  settlementAgent: TerminalSendSettlementAgent | null
  inputAccepted: RuntimeTerminalPromptDelivery
} {
  const settlementAgent = isTerminalSendSettlementAgent(args.foregroundAgent)
    ? args.foregroundAgent
    : isTerminalSendSettlementAgent(args.launchAgent)
      ? args.launchAgent
      : null
  return {
    settlementAgent,
    inputAccepted: {
      requestId: args.requestId,
      stages: ['input_accepted'],
      provider: settlementAgent ?? 'unsupported',
      observation: settlementAgent ? 'supported' : 'unsupported',
      processIncarnation: args.processIncarnation,
      generation: args.generation,
      baselineWorkingSequence: args.baseline.workingSequence,
      baselineExplicitWorkingStartedAt: args.baseline.explicitWorkingStartedAt,
      baselinePermissionSequence: args.baseline.permissionSequence,
      submit: args.submit
    }
  }
}

export function isAgentPromptStalledError(error: unknown): boolean {
  if (error instanceof Error && error.message === AGENT_PROMPT_STALLED_ERROR) {
    return true
  }
  // Relayed submissions carry the verdict in RPC error code, not message.
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === AGENT_PROMPT_STALLED_ERROR
  )
}

export function readAgentPromptWaitText(
  cache: AgentPromptWaitTextCache,
  outputSequence: number,
  readWaitText: () => string
): string {
  if (cache.outputSequence === outputSequence && cache.waitText !== undefined) {
    return cache.waitText
  }
  const waitText = readWaitText()
  cache.outputSequence = outputSequence
  cache.waitText = waitText
  return waitText
}

export async function verifyAgentPromptSubmission(
  options: AgentPromptVerificationOptions
): Promise<void> {
  throwIfAgentPromptAborted(options.signal)
  assertPromptNotBlocked(options.baseline, options.baseline)

  const deadline = Date.now() + (options.timeoutMs ?? AGENT_PROMPT_EFFECT_TIMEOUT_MS)
  while (Date.now() < deadline) {
    const current = options.readActivity()
    assertSamePromptGeneration(options.baseline, current)
    assertPromptNotBlocked(options.baseline, current)
    if (
      agentPromptEffectAccepted(
        options.baseline,
        current,
        options.acceptTurnStart,
        options.allowHookEvidence,
        options.allowOutputEvidence
      )
    ) {
      return
    }
    await waitForAgentPromptPoll(options.signal, options.pollMs)
  }

  const current = options.readActivity()
  assertSamePromptGeneration(options.baseline, current)
  assertPromptNotBlocked(options.baseline, current)
  if (
    agentPromptEffectAccepted(
      options.baseline,
      current,
      options.acceptTurnStart,
      options.allowHookEvidence,
      options.allowOutputEvidence
    )
  ) {
    return
  }
  throw new Error(AGENT_PROMPT_STALLED_ERROR)
}

/** True once a turn started, or a permission prompt or new process makes another Enter unsafe. */
export async function agentPromptSettledWithin(
  held: Pick<AgentPromptVerificationOptions, 'baseline' | 'readActivity'>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  pollMs?: number
): Promise<boolean> {
  try {
    await verifyAgentPromptSubmission({
      baseline: held.baseline,
      readActivity: held.readActivity,
      allowOutputEvidence: false,
      timeoutMs,
      pollMs,
      signal
    })
    return true
  } catch (error) {
    return !isAgentPromptStalledError(error)
  }
}

function agentPromptEffectAccepted(
  baseline: AgentPromptActivity,
  current: AgentPromptActivity,
  acceptTurnStart?: (evidence: AgentPromptTurnStartEvidence) => boolean,
  allowHookEvidence = true,
  allowOutputEvidence = true
): boolean {
  const hook: HookTurnStart | undefined =
    allowHookEvidence && observedHookWorkingAfterBaseline(baseline, current)
      ? {
          kind: 'hook',
          workingStartedAt: current.explicitWorkingStartedAt!,
          ...(current.codexBrief ? { codexBrief: current.codexBrief } : {})
        }
      : undefined
  if (current.workingSequence > baseline.workingSequence) {
    return (
      acceptTurnStart?.({
        kind: 'lifecycle',
        workingSequence: current.workingSequence,
        ...(hook?.codexBrief ? { hook } : {})
      }) ?? true
    )
  }
  if (hook) {
    return acceptTurnStart?.(hook) ?? true
  }
  return allowOutputEvidence && observedDeliveryEvidence(baseline, current)
}

// Direct hooks survive hidden/headless operation; require a new stateStartedAt, never a refreshed same-state ping (#16095).
function observedHookWorkingAfterBaseline(
  baseline: AgentPromptActivity,
  current: AgentPromptActivity
): boolean {
  return (
    current.explicitWorkingStartedAt !== null &&
    current.explicitWorkingStartedAt > (baseline.explicitWorkingStartedAt ?? 0)
  )
}

// Already-working agents cannot emit a new working edge; post-Enter bytes prove delivery. Idle agents still owe a turn start.
function observedDeliveryEvidence(
  baseline: AgentPromptActivity,
  current: AgentPromptActivity
): boolean {
  return baseline.status === 'working' && current.outputSequence > baseline.outputSequence
}

function assertSamePromptGeneration(
  baseline: AgentPromptActivity,
  current: AgentPromptActivity
): void {
  if (current.generation !== baseline.generation) {
    throw new Error('terminal_handle_stale')
  }
}

function assertPromptNotBlocked(baseline: AgentPromptActivity, current: AgentPromptActivity): void {
  if (current.status === 'permission' || current.permissionSequence > baseline.permissionSequence) {
    throw new Error('agent_prompt_blocked')
  }
}

function throwIfAgentPromptAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('request_aborted')
  }
}

async function waitForAgentPromptPoll(
  signal?: AbortSignal,
  pollMs = AGENT_PROMPT_EFFECT_POLL_MS
): Promise<void> {
  if (!signal) {
    await new Promise((resolve) => setTimeout(resolve, pollMs))
    return
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('request_aborted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, pollMs)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) {
      onAbort()
    }
  })
}

export async function settleAcceptedAgentPromptDelivery(args: {
  inputAccepted: RuntimeTerminalPromptDelivery
  baseline: AgentPromptActivity
  readActivity: () => AgentPromptActivity
  acceptTurnStart: (evidence: AgentPromptTurnStartEvidence) => boolean
  forgetRequest: () => void
  markTurnStarted: () => void
  signal?: AbortSignal
  timeoutMs: number
}): Promise<RuntimeTerminalPromptDelivery> {
  try {
    await verifyAgentPromptSubmission({
      baseline: args.baseline,
      readActivity: args.readActivity,
      acceptTurnStart: args.acceptTurnStart,
      allowOutputEvidence: false,
      signal: args.signal,
      timeoutMs: args.timeoutMs
    })
    args.forgetRequest()
    args.markTurnStarted()
    return {
      ...args.inputAccepted,
      stages: ['input_accepted', 'turn_started']
    }
  } catch (error) {
    if (error instanceof Error && error.message === AGENT_PROMPT_STALLED_ERROR) {
      return args.inputAccepted
    }
    if (error instanceof Error && error.message === 'agent_prompt_blocked') {
      args.forgetRequest()
      return { ...args.inputAccepted, observation: 'permission' }
    }
    throw error
  }
}
