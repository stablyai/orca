import {
  type AgentPromptActivity,
  agentPromptEffectAccepted,
  isAgentPromptStalledError,
  verifyAgentPromptSubmission
} from './agent-prompt-submission-verification'

export type HeldAgentPrompt = {
  baseline: AgentPromptActivity
  readActivity: () => AgentPromptActivity
  /** Synchronous writability recheck run after the last await, immediately before retry Enter. */
  assertWritable?: () => void
  canSubmit?: () => boolean
  write?: (data: string, canDispatch: () => boolean) => boolean | Promise<boolean>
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

export async function dispatchHeldPromptRetry(
  held: HeldAgentPrompt,
  signal: AbortSignal | undefined,
  deadline: number,
  draftSequence: number | undefined,
  holdsPrompt: () => Promise<boolean>,
  write: (canDispatch: () => boolean) => boolean | Promise<boolean> | undefined
): Promise<boolean> {
  const { baseline } = held
  for (;;) {
    let refresh = false
    const canDispatch = () => {
      held.assertWritable?.()
      const current = held.readActivity()
      if (
        signal?.aborted ||
        Date.now() >= deadline ||
        current.generation !== baseline.generation ||
        current.status === 'permission' ||
        current.permissionSequence !== baseline.permissionSequence ||
        (current.status === 'working' && baseline.status !== 'working') ||
        agentPromptEffectAccepted(baseline, current, undefined, true, false) ||
        held.canSubmit?.() === false
      ) {
        return false
      }
      refresh = draftSequence !== undefined && draftSequence !== current.outputSequence
      return !refresh
    }
    const sent = canDispatch() && (await write(canDispatch))
    if (!refresh) {
      return sent === true
    }
    draftSequence = held.readActivity().outputSequence
    if (!(await holdsPrompt())) {
      return false
    }
  }
}
