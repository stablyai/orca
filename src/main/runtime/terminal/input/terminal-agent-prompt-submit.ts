import { agentPromptObservationSignal } from './agent-prompt-signals'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import type { RuntimeTerminalSend } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import { OrcaRuntimeWithWriteTerminalAgentPrompt } from './terminal-agent-prompt'
import type { AgentPromptSubmissionWritten } from './agent-prompt-submission-receipt'
import {
  AgentPromptPermissionReturnedError,
  waitWhileAgentPromptBlocked
} from './agent-prompt-permission-hold'

export abstract class OrcaRuntimeWithSubmitTerminalAgentPrompt extends OrcaRuntimeWithWriteTerminalAgentPrompt {
  abstract readonly agentTransitions: Pick<AgentTransitionDetector, 'subscribe'>

  /** Every prompt write judges a restored permission wait on the screen as it is now (#35962). */
  protected override writeTerminalAgentPrompt(
    handle: string,
    ptyId: string,
    generation: number,
    pastePayload: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<AgentPromptSubmissionWritten> {
    const write = () =>
      super.writeTerminalAgentPrompt(handle, ptyId, generation, pastePayload, options)
    return this.refreshRestoredWait(handle, ptyId)?.then(write) ?? write()
  }

  protected async submitTerminalAgentPrompt(
    handle: string,
    ptyId: string,
    prompt: string,
    payload: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<RuntimeTerminalSend> {
    const generation = this.getPtyLifecycleGeneration(ptyId)
    for (;;) {
      if (options.onPermission === 'wait') {
        await this.waitWhileTerminalAgentPromptBlocked(handle, ptyId, generation, options)
      }
      try {
        const written = await this.serializeAgentPromptSubmission(
          ptyId,
          generation,
          async () => {
            this.assertLiveTerminalHandleTargetsPty(handle, ptyId)
            this.assertAgentPromptGeneration(ptyId, generation)
            this.assertAgentPromptExpectedBinding(handle, options.expectedBinding)
            return await this.writeTerminalAgentPrompt(handle, ptyId, generation, payload, {
              ...options,
              promptForSchedule: prompt,
              deferSubmissionVerify: true
            })
          },
          { signal: agentPromptObservationSignal(options) }
        )
        // The read-only watch runs outside the queue, so it never holds a later prompt (#57417).
        const delivery = await (written.verify?.() ?? written)
        return {
          handle,
          accepted: true,
          bytesWritten: delivery.bytesWritten,
          ...(delivery.prompt ? { prompt: delivery.prompt } : {})
        }
      } catch (error) {
        // A prompt that came back before the paste wrote nothing, so the hold resumes.
        if (!(error instanceof AgentPromptPermissionReturnedError)) {
          throw error
        }
      }
    }
  }

  /** Outside the per-PTY queue, so a held prompt never delays another caller's write or refusal. */
  private waitWhileTerminalAgentPromptBlocked(
    handle: string,
    ptyId: string,
    generation: number,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<void> {
    const paneKey = this.getPaneKeyForTerminalHandle(handle)
    return waitWhileAgentPromptBlocked({
      isBlocked: () => {
        this.assertAgentPromptGeneration(ptyId, generation)
        this.assertAgentPromptExpectedBinding(handle, options.expectedBinding)
        const activity = this.getAgentPromptActivity(handle, ptyId)
        return this.isAgentPromptPermissionBlocked(activity, activity)
      },
      refresh: () => this.refreshRestoredWait(handle, ptyId),
      ...(paneKey
        ? {
            subscribeStatus: (wake: () => void) =>
              this.agentTransitions.subscribe((change) => {
                if (change.paneKey === paneKey) {
                  wake()
                }
              })
          }
        : {}),
      subscribeExit: (exited) => this.subscribeToPtyExit(ptyId, exited),
      signal: agentPromptObservationSignal(options)
    })
  }
}
