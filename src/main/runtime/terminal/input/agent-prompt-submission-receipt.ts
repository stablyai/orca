import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type {
  RuntimeTerminalPromptDelivery,
  RuntimeTerminalPromptSubmit,
  RuntimeTerminalSend
} from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import {
  AGENT_PROMPT_STALLED_ERROR,
  verifyAgentPromptSubmission,
  type AgentPromptActivity,
  type AgentPromptTurnStartEvidence
} from './agent-prompt-submission-verification'

export function isTerminalSendSettlementAgent(
  agent: TerminalAgent | null | undefined
): agent is 'antigravity' | 'claude' | 'codex' {
  return agent === 'antigravity' || agent === 'claude' || agent === 'codex'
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
  settlementAgent: 'antigravity' | 'claude' | 'codex' | null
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

/** The prompt's own write result; a receipt watch (with `deferSubmissionVerify`) runs later, in `verify` (#57417). */
export type AgentPromptSubmissionWritten = {
  submits: number
  bytesWritten: number
  prompt?: RuntimeTerminalPromptDelivery
  /** The receipt watch; the caller runs it after the queue turn ends. Plain sends have none. */
  verify?: () => Promise<AgentPromptSubmissionWritten>
}

type AgentPromptReceiptRequest = {
  handle: string
  generation: number
  requestId: string
  observationTimeoutMs?: number
  onInputAccepted?: (send: RuntimeTerminalSend) => void
  withheld: boolean
  submit: RuntimeTerminalPromptSubmit
  readProcessIncarnation: () => string
  readForegroundAgent: () => TerminalAgent | null
  readLaunchAgent: () => TerminalAgent | null
  registerRequest: (workingSequence: number, explicitWorkingStartedAt: number | null) => void
  acceptTurnStart: (
    workingSequence: number,
    explicitWorkingStartedAt: number | null,
    evidence: AgentPromptTurnStartEvidence
  ) => boolean
  forgetRequest: () => void
}

/** Builds the post-write watch: plain verification, or a queued-acceptance receipt with turn-start attribution. */
export function buildAgentPromptSubmissionVerify(deps: {
  baseline: AgentPromptActivity
  readActivity: () => AgentPromptActivity
  timeoutMs: number
  signal?: AbortSignal
  submits: number
  bytesWritten: number
  /** Marks a staged Windows Antigravity prompt file once the watch proves its turn's fate. */
  promptFile?: { track: (turnStarted: boolean) => void; baselineTurnStarted: boolean }
  request?: AgentPromptReceiptRequest
}): () => Promise<AgentPromptSubmissionWritten> {
  const { baseline, readActivity, timeoutMs, signal, submits, bytesWritten } = deps
  return async () => {
    const request = deps.request
    if (!request) {
      await verifyAgentPromptSubmission({ baseline, readActivity, timeoutMs, signal })
      deps.promptFile?.track(deps.promptFile.baselineTurnStarted)
      return { submits, bytesWritten }
    }
    const { settlementAgent, inputAccepted } = buildAcceptedAgentPromptDelivery({
      requestId: request.requestId,
      foregroundAgent: request.readForegroundAgent(),
      launchAgent: request.readLaunchAgent(),
      processIncarnation: request.readProcessIncarnation(),
      generation: request.generation,
      baseline,
      submit: request.submit
    })
    request.onInputAccepted?.({
      handle: request.handle,
      accepted: true,
      bytesWritten,
      prompt: inputAccepted
    })
    // Without a lifecycle verifier, report accepted input; inability to prove submission must not fail Dispatch.
    if (!settlementAgent || request.withheld) {
      return { submits, bytesWritten, prompt: inputAccepted }
    }
    request.registerRequest(baseline.workingSequence, baseline.explicitWorkingStartedAt)
    try {
      await verifyAgentPromptSubmission({
        baseline,
        readActivity,
        acceptTurnStart: (evidence) =>
          request.acceptTurnStart(
            baseline.workingSequence,
            baseline.explicitWorkingStartedAt,
            evidence
          ),
        allowOutputEvidence: false,
        signal,
        timeoutMs: request.observationTimeoutMs ?? timeoutMs
      })
      request.forgetRequest()
      deps.promptFile?.track(true)
      return {
        submits,
        bytesWritten,
        prompt: { ...inputAccepted, stages: ['input_accepted', 'turn_started'] }
      }
    } catch (error) {
      if (error instanceof Error && error.message === AGENT_PROMPT_STALLED_ERROR) {
        return { submits, bytesWritten, prompt: inputAccepted }
      }
      if (error instanceof Error && error.message === 'agent_prompt_blocked') {
        request.forgetRequest()
        return { submits, bytesWritten, prompt: { ...inputAccepted, observation: 'permission' } }
      }
      throw error
    }
  }
}
