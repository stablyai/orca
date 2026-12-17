import {
  type AgentPromptActivity,
  isAgentPromptStalledError,
  verifyAgentPromptSubmission
} from './agent-prompt-submission-verification'

export type HeldAgentPrompt = {
  baseline: AgentPromptActivity
  readActivity: () => AgentPromptActivity
  /** Synchronous writability recheck run after the last await, immediately before retry Enter. */
  assertWritable?: () => void
  canSubmit?: () => boolean
  prompt: string | undefined
  heldBudgetMs: number
}

/** True once a turn started, or a permission prompt or new process makes another Enter unsafe. */
export async function agentPromptSettledWithin(
  held: HeldAgentPrompt,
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
