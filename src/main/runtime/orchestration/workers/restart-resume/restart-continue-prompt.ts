import type { TerminalInputPart } from '../../../terminal/input/terminal-input-part'
import type { TerminalWorkerRestartResumeDeps } from './terminal-worker-restart-resume'

/** How long a restart continue prompt has to start the resumed agent's turn. */
const RESTART_CONTINUE_OBSERVE_MS = 15_000

/** Like a start's brief, the continue prompt's Enter is held while it would answer a dialog or
 *  submit someone's typing. */
export async function sendRestartContinuePrompt(
  input: Pick<TerminalInputPart, 'sendTerminalAgentPrompt'>,
  handle: string,
  prompt: string,
  requestId: string,
  expectedBinding?: { ptyId: string; processIncarnation: string },
  onSubmitted?: () => void
): ReturnType<TerminalWorkerRestartResumeDeps['sendPrompt']> {
  const sent = await input.sendTerminalAgentPrompt(handle, prompt, {
    inputKind: 'orchestration',
    acceptQueued: true,
    observationTimeoutMs: RESTART_CONTINUE_OBSERVE_MS,
    requestId,
    expectedBinding,
    withholdSubmitOnDialog: true,
    onInputAccepted: ({ prompt: accepted }) => {
      if (accepted?.submit && !('withheldFor' in accepted.submit)) {
        onSubmitted?.()
      }
    }
  })
  const submit = sent.prompt?.submit
  if (submit && 'withheldFor' in submit) {
    return { withheldFor: submit.withheldFor }
  }
  // Only a provider that reports turns can prove a dropped prompt.
  return sent.prompt?.observation === 'supported'
    ? sent.prompt.stages.includes('turn_started')
    : 'unobserved'
}
