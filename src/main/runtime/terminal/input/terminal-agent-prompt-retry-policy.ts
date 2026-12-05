import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import {
  isAgentPromptStalledError,
  verifyAgentPromptSubmission,
  type AgentPromptActivity
} from './agent-prompt-submission-verification'
import { openCodeCollapsesPaste } from '../../../../shared/agent-launch/startup/agent-prompt-injection'

export type HeldAgentPrompt = {
  baseline: AgentPromptActivity
  readActivity: () => AgentPromptActivity
  /** Synchronous writability recheck run after the last await, immediately before retry Enter. */
  assertWritable?: () => void
  prompt: string | undefined
  heldBudgetMs: number
}

/** Whether an OpenCode send keeps retrying past its resolution: OpenCode inserts a paste it
 *  collapses into `[Pasted ~N lines]` asynchronously, so an Enter that beats it leaves the prompt
 *  unsent (#45760). */
export function armsOpenCodePasteRetry(held: HeldAgentPrompt): boolean {
  return held.prompt !== undefined && openCodeCollapsesPaste(held.prompt)
}

/** Whether an OMP send keeps retrying past its resolution: a starting OMP takes a launch prompt's
 *  paste but drops the Enter written with it until it lifts its submit gate, after it already
 *  reports idle (#65585). Only launch sends arm it, since a running OMP hands back some prompts on
 *  purpose (a bare slash, `!cmd` while busy) that must not be resent. */
export function armsOmpLaunchSubmitRetry(options: RuntimeAgentPromptWriteOptions): boolean {
  return options.inputKind === 'launch' && options.composerReady === true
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
