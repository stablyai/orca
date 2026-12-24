import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import {
  agentPromptObservationSignal,
  assertAgentPromptRequestActive
} from './agent-prompt-signals'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import type {
  RuntimeTerminalPromptDelivery,
  RuntimeTerminalSend
} from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import { OrcaRuntimeWithWriteTerminalAgentPrompt } from './terminal-agent-prompt'
import {
  AgentPromptPermissionReturnedError,
  waitWhileAgentPromptBlocked
} from './agent-prompt-permission-hold'
import { getDisplayPromptLifecycle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { agentComposerProvablyOccupied } from './occupied-agent-composer'
import { isAgentQuestionUnanswered, type TerminalPersonHold } from './terminal-person-hold'

export abstract class OrcaRuntimeWithSubmitTerminalAgentPrompt extends OrcaRuntimeWithWriteTerminalAgentPrompt {
  private readonly agentPromptSubmissionQueues = new Map<string, PrioritySemaphore>()

  abstract readonly agentTransitions: Pick<AgentTransitionDetector, 'subscribe'>

  /** Every prompt write judges a restored permission wait on the screen as it is now (#35962). */
  protected override writeTerminalAgentPrompt(
    handle: string,
    ptyId: string,
    generation: number,
    pastePayload: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<{ submits: number; bytesWritten: number; prompt?: RuntimeTerminalPromptDelivery }> {
    const write = () =>
      super.writeTerminalAgentPrompt(handle, ptyId, generation, pastePayload, options)
    return this.refreshRestoredWait(handle, ptyId)?.then(write) ?? write()
  }

  /** The open question or unsent draft a person left in the pane, however long it has been there. */
  async readTerminalPersonHold(handle: string): Promise<TerminalPersonHold | null> {
    const ptyId = this.getTerminalAgentStatusPtyId(handle)
    const unanswered = isAgentQuestionUnanswered({
      agent: this.getPaneAgentForTuiIdle(ptyId),
      hook: this.getFreshExplicitAgentStatusForPty(handle, ptyId, { ignoreStaleness: true }),
      pty: this.ptysById.get(ptyId),
      title: getDisplayPromptLifecycle(
        this.agentPromptLifecycleByPtyId.get(ptyId),
        this.getPtyTitleDisplayClear(ptyId)
      )
    })
    if (unanswered) {
      return 'agent-interactive-prompt'
    }
    // Why not a provider's screen: the write never refuses on one, and each read is a round trip.
    if (!this.providerSnapshotPreferredPtys.has(ptyId)) {
      await this.catchUpTrustedScreen(ptyId)
    }
    return !this.composerHoldsOwnMailNotice(ptyId) &&
      agentComposerProvablyOccupied(
        this.readWholeScreenModel(ptyId),
        this.getPtyOutputSequence(ptyId),
        this.getMailRecipientAgent(ptyId)
      )
      ? 'agent-unexpected-composer-text'
      : null
  }

  protected async serializeAgentPromptSubmission<T>(
    ptyId: string,
    generation: number,
    signal: AbortSignal | undefined,
    submit: () => Promise<T>
  ): Promise<T> {
    assertAgentPromptRequestActive(signal)
    const queueKey = `${ptyId}\u0000${generation}`
    const queue = this.agentPromptSubmissionQueues.get(queueKey) ?? new PrioritySemaphore(1)
    this.agentPromptSubmissionQueues.set(queueKey, queue)
    const release = await queue.acquire(0, signal).catch((error: unknown) => {
      assertAgentPromptRequestActive(signal)
      throw error
    })
    try {
      // A disconnect can withdraw a waiter, but must never release an in-flight paste.
      assertAgentPromptRequestActive(signal)
      return await submit()
    } finally {
      if (queue.pendingCount === 0) {
        this.agentPromptSubmissionQueues.delete(queueKey)
      }
      release()
    }
  }

  protected async submitTerminalAgentPrompt(
    handle: string,
    ptyId: string,
    prompt: string,
    payload: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<RuntimeTerminalSend> {
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const signal = agentPromptObservationSignal(options)
    for (;;) {
      if (options.onPermission === 'wait') {
        await this.waitWhileTerminalAgentPromptBlocked(handle, ptyId, generation, options, signal)
      }
      try {
        const delivery = await this.serializeAgentPromptSubmission(
          ptyId,
          generation,
          signal,
          async () => {
            this.assertLiveTerminalHandleTargetsPty(handle, ptyId)
            this.assertAgentPromptGeneration(ptyId, generation)
            this.assertAgentPromptExpectedBinding(handle, options.expectedBinding)
            return await this.writeTerminalAgentPrompt(handle, ptyId, generation, payload, {
              ...options,
              promptForSchedule: prompt
            })
          }
        )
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
    options: RuntimeAgentPromptWriteOptions,
    signal: AbortSignal | undefined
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
      signal
    })
  }
}
