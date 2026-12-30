import { AGENT_PROMPT_EFFECT_TIMEOUT_MS } from '../../../../../../../../shared/orchestration/orchestration-timing-budgets'
import type { RuntimeTerminalPromptDelivery } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'

/** Observed/permission prove live input handling; unsupported keeps accepted-write evidence.
 * Unobserved means supported observation timed out after write: unverifiable, never dead, and no safe blind resend. */
export type WorkerTurnStartVerdict = 'observed' | 'permission' | 'unsupported' | 'unobserved'

export type WorkerTurnStartObservation = {
  verdict: WorkerTurnStartVerdict
  prompt?: RuntimeTerminalPromptDelivery
  /** Why an `unobserved` start is unknown, when the default PTY wording does not fit. */
  reason?: string
  /** Held as a card in a chat's queue; it runs when the chat's current turn ends. */
  queued?: boolean
  /** Held by a structured worker whose agent is still starting; handed over when it attaches. */
  agentStarting?: { clientMessageId: string }
}

function classifyPromptDelivery(prompt: RuntimeTerminalPromptDelivery): WorkerTurnStartVerdict {
  if (prompt.stages.includes('turn_started')) {
    return 'observed'
  }
  if (prompt.observation === 'permission') {
    return 'permission'
  }
  if (prompt.observation === 'supported') {
    return 'unobserved'
  }
  // 'unsupported' (and an old host's missing observation) leaves acceptance as the best receipt.
  return 'unsupported'
}

/** Reuse terminal.send's lifecycle/hook observer, never output bytes; client grace already includes AGENT_PROMPT_EFFECT_TIMEOUT_MS. */
export async function observeWorkerTurnStart(args: {
  runtime: OrcaRuntimeService
  db?: OrchestrationDb
  dispatchId?: string
  terminalHandle: string
  prompt: RuntimeTerminalPromptDelivery | undefined
  timeoutMs?: number
  requireBriefFetch?: boolean
}): Promise<WorkerTurnStartObservation> {
  if (args.db && args.dispatchId) {
    const dispatch = args.db.dispatches.getDispatchContextById(args.dispatchId)
    if (dispatch?.brief_fetched_at) {
      if (args.prompt) {
        args.runtime.parts.input.forgetTerminalAgentPromptRequest(args.terminalHandle, args.prompt)
      }
      return {
        verdict: 'observed',
        ...(args.prompt
          ? { prompt: { ...args.prompt, stages: ['input_accepted', 'turn_started'] } }
          : {})
      }
    }
  }
  if (!args.prompt) {
    return { verdict: 'unsupported' }
  }
  const submit = args.prompt.submit
  if (submit && 'withheldFor' in submit) {
    // No Enter was written, so no turn can start to observe.
    return {
      verdict: 'unobserved',
      prompt: args.prompt,
      reason:
        submit.withheldFor === 'terminal-input'
          ? "Orca typed the brief but did not press Enter: someone typed into the worker's terminal after the paste. Check its prompt holds only the brief, then submit it."
          : `Orca typed the brief but did not press Enter: the screen showed a dialog (${submit.withheldFor}). Answer it in the worker's terminal, then submit the brief.`
    }
  }
  const verdict = classifyPromptDelivery(args.prompt)
  // A Muse brief pointer can be written without the TUI submitting it.
  const briefOnly = verdict === 'unsupported' && args.requireBriefFetch
  if (verdict !== 'unobserved' && !briefOnly) {
    return { verdict, prompt: args.prompt }
  }
  const controller = new AbortController()
  let fetchedBrief = false
  const unsubscribeBrief =
    args.db && args.dispatchId
      ? args.db.dispatchBriefs.onDispatchBriefFetched(args.dispatchId, () => {
          fetchedBrief = true
          controller.abort()
        })
      : undefined
  // Re-check after subscribing so a brief fetched between the initial read and subscribe cannot race.
  if (
    args.db &&
    args.dispatchId &&
    args.db.dispatches.getDispatchContextById(args.dispatchId)?.brief_fetched_at
  ) {
    unsubscribeBrief?.()
    args.runtime.parts.input.forgetTerminalAgentPromptRequest(args.terminalHandle, args.prompt)
    return {
      verdict: 'observed',
      prompt: { ...args.prompt, stages: ['input_accepted', 'turn_started'] }
    }
  }
  let observed: RuntimeTerminalPromptDelivery
  try {
    const timeoutMs = args.timeoutMs ?? AGENT_PROMPT_EFFECT_TIMEOUT_MS
    if (briefOnly) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs)
        controller.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            resolve()
          },
          { once: true }
        )
      })
      observed = args.prompt
    } else {
      observed = await args.runtime.parts.input.observeTerminalAgentPrompt(
        args.terminalHandle,
        args.prompt,
        timeoutMs,
        controller.signal
      )
    }
  } catch {
    if (fetchedBrief) {
      args.runtime.parts.input.forgetTerminalAgentPromptRequest(args.terminalHandle, args.prompt)
      return {
        verdict: 'observed',
        prompt: { ...args.prompt, stages: ['input_accepted', 'turn_started'] }
      }
    }
    // Observation failure cannot revoke authority for input that was already accepted.
    return { verdict: 'unobserved', prompt: args.prompt }
  } finally {
    unsubscribeBrief?.()
  }
  if (fetchedBrief) {
    args.runtime.parts.input.forgetTerminalAgentPromptRequest(args.terminalHandle, args.prompt)
    return {
      verdict: 'observed',
      prompt: { ...observed, stages: ['input_accepted', 'turn_started'] }
    }
  }
  if (briefOnly || observed.observation === 'incarnation_replaced') {
    // A missing brief receipt or a replaced PTY leaves the accepted write unproven.
    return { verdict: 'unobserved', prompt: observed }
  }
  return { verdict: classifyPromptDelivery(observed), prompt: observed }
}

export function describeUnobservedWorkerTurnStart(agent: string | null): string {
  const name = agent ?? 'the agent'
  return (
    `Dispatch input (text and Enter) was written, but ${name}'s turn start was not observed ` +
    `(waited up to ${Math.round(AGENT_PROMPT_EFFECT_TIMEOUT_MS / 1000)}s). The agent may still be ` +
    'starting, may be wedged (for example waiting on network), or may hold the prompt unsent in ' +
    'its composer: check with `terminal read` before resending. This is unverifiable, not proof ' +
    'the worker is dead. If the worker recovers and reports, this Dispatch settles normally.'
  )
}
