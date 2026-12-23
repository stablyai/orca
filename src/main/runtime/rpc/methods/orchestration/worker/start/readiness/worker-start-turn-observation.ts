import { setTimeout as delay } from 'node:timers/promises'
import { isHeldAgentPromptDraft } from '../../../../../../../../shared/agent-launch/startup/agent-prompt-injection'
import { AGENT_PROMPT_EFFECT_TIMEOUT_MS } from '../../../../../../../../shared/orchestration/orchestration-timing-budgets'
import type { RuntimeTerminalPromptDelivery } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { CursorWorkerComposerSnapshot } from '../../../../../../terminal/input/orca-runtime-agent-prompt-request-correlation'

const CURSOR_BRIEF_CONFIRM_MS = 250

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
  agentStarting?: true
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

export async function cursorWorkerBriefRemainsHeld(
  runtime: Pick<OrcaRuntimeService, 'readCursorWorkerComposer'>,
  handle: string,
  before: CursorWorkerComposerSnapshot | null,
  prompt: RuntimeTerminalPromptDelivery | undefined,
  brief: string
): Promise<boolean> {
  if (
    before?.draft !== '' ||
    prompt?.observation !== 'unsupported' ||
    !prompt.submit ||
    !('enteredAt' in prompt.submit) ||
    before.processIncarnation !== prompt.processIncarnation ||
    before.generation !== prompt.generation
  ) {
    return false
  }
  const matchingDraft = async (): Promise<string | null> => {
    const current = await runtime.readCursorWorkerComposer(handle).catch(() => null)
    return current &&
      current.ptyId === before.ptyId &&
      current.generation === before.generation &&
      current.processIncarnation === before.processIncarnation &&
      current.typedInputRevision === before.typedInputRevision &&
      isHeldAgentPromptDraft(current.draft, brief, 1)
      ? current.draft
      : null
  }
  const draft = await matchingDraft()
  if (!draft) {
    return false
  }
  // Give a submitted composer time to clear before treating its draft as held.
  await delay(CURSOR_BRIEF_CONFIRM_MS)
  return (await matchingDraft()) === draft
}

/** Reuse terminal.send's lifecycle/hook observer, never output bytes; client grace already includes AGENT_PROMPT_EFFECT_TIMEOUT_MS. */
export async function observeWorkerTurnStart(args: {
  runtime: OrcaRuntimeService
  db?: OrchestrationDb
  dispatchId?: string
  terminalHandle: string
  prompt: RuntimeTerminalPromptDelivery | undefined
  cursorBriefHeld?: boolean
  timeoutMs?: number
}): Promise<WorkerTurnStartObservation> {
  if (args.db && args.dispatchId) {
    const dispatch = args.db.getDispatchContextById(args.dispatchId)
    if (dispatch?.brief_fetched_at) {
      if (args.prompt) {
        args.runtime.forgetTerminalAgentPromptRequest?.(args.terminalHandle, args.prompt)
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
  if (verdict === 'unsupported' && args.cursorBriefHeld) {
    return {
      verdict: 'unobserved',
      prompt: args.prompt,
      reason:
        'Cursor still showed the brief in the worker composer after Enter. Check the terminal before sending it again.'
    }
  }
  if (verdict !== 'unobserved') {
    return { verdict, prompt: args.prompt }
  }
  const controller = new AbortController()
  let fetchedBrief = false
  const unsubscribeBrief =
    args.db && args.dispatchId
      ? args.db.onDispatchBriefFetched(args.dispatchId, () => {
          fetchedBrief = true
          controller.abort()
        })
      : undefined
  // Re-check after subscribing so a brief fetched between the initial read and subscribe cannot race.
  if (
    args.db &&
    args.dispatchId &&
    args.db.getDispatchContextById(args.dispatchId)?.brief_fetched_at
  ) {
    unsubscribeBrief?.()
    args.runtime.forgetTerminalAgentPromptRequest?.(args.terminalHandle, args.prompt)
    return {
      verdict: 'observed',
      prompt: { ...args.prompt, stages: ['input_accepted', 'turn_started'] }
    }
  }
  let observed: RuntimeTerminalPromptDelivery
  try {
    observed = await args.runtime.observeTerminalAgentPrompt(
      args.terminalHandle,
      args.prompt,
      args.timeoutMs ?? AGENT_PROMPT_EFFECT_TIMEOUT_MS,
      controller.signal
    )
  } catch {
    if (fetchedBrief) {
      args.runtime.forgetTerminalAgentPromptRequest?.(args.terminalHandle, args.prompt)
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
    args.runtime.forgetTerminalAgentPromptRequest?.(args.terminalHandle, args.prompt)
    return {
      verdict: 'observed',
      prompt: { ...observed, stages: ['input_accepted', 'turn_started'] }
    }
  }
  if (observed.observation === 'incarnation_replaced') {
    // The PTY under this handle changed mid-observation; the accepted write is unproven.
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
