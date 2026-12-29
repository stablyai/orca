import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import {
  agentPromptObservationSignal,
  assertAgentPromptRequestActive
} from './agent-prompt-signals'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import type {
  RuntimeTerminalPromptDelivery,
  RuntimeTerminalSend
} from '#shared/terminal/runtime/runtime-terminal-send-contract'
import type { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import {
  AgentPromptPermissionReturnedError,
  waitWhileAgentPromptBlocked,
  isAgentPromptPermissionBlocked
} from './agent-prompt-permission-hold'
import type { AgentPromptActivity } from './agent-prompt-submission-verification'
import type { RestoredAgentDialogs } from '../wait/restored-agent-dialogs'
import type { AgentPromptWritability } from './agent-prompt-writability'

type AgentPromptDelivery = {
  submits: number
  bytesWritten: number
  prompt?: RuntimeTerminalPromptDelivery
}

/** `observeTurnStart` watches for the registered request's turn once the terminal takes the next prompt. */
export type WrittenAgentPrompt = AgentPromptDelivery & {
  observeTurnStart?: () => Promise<RuntimeTerminalPromptDelivery>
}

export type AgentPromptSubmissionsHost = {
  getLifecycleGeneration(ptyId: string): number
  assertHandleTargetsPty(handle: string, ptyId: string): void
  getActivity(handle: string, ptyId: string): AgentPromptActivity
  getPaneKey(handle: string): string | null
  subscribeTransitions: AgentTransitionDetector['subscribe']
  subscribeToExit(ptyId: string, exited: () => void): () => void
  write(
    handle: string,
    ptyId: string,
    generation: number,
    pastePayload: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<WrittenAgentPrompt>
}

/** Writes prompts one at a time per terminal, holding one back while the agent asks for permission. */
export class AgentPromptSubmissions {
  private readonly queues = new Map<string, PrioritySemaphore>()

  constructor(
    private readonly host: AgentPromptSubmissionsHost,
    private readonly writability: AgentPromptWritability,
    private readonly restoredDialogs: RestoredAgentDialogs
  ) {}

  async serialize(
    ptyId: string,
    generation: number,
    signal: AbortSignal | undefined,
    submit: () => Promise<WrittenAgentPrompt>
  ): Promise<AgentPromptDelivery> {
    assertAgentPromptRequestActive(signal)
    const queueKey = `${ptyId}\u0000${generation}`
    const queue = this.queues.get(queueKey) ?? new PrioritySemaphore(1)
    this.queues.set(queueKey, queue)
    const waitingAhead = queue.pendingCount
    const acquiring = queue.acquire(0, signal)
    const queuedAt = queue.pendingCount > waitingAhead ? Date.now() : null
    const logQueueWait = (outcome: 'waited' | 'cancelled'): void => {
      if (queuedAt !== null) {
        const waitedMs = Date.now() - queuedAt
        console.info('[terminal] agent prompt queued behind another', { ptyId, outcome, waitedMs })
      }
    }
    const release = await acquiring.catch((error: unknown) => {
      logQueueWait('cancelled')
      assertAgentPromptRequestActive(signal)
      throw error
    })
    let written: WrittenAgentPrompt
    try {
      logQueueWait('waited')
      // A disconnect can withdraw a waiter, but must never release an in-flight paste.
      assertAgentPromptRequestActive(signal)
      written = await submit()
    } finally {
      if (queue.pendingCount === 0) {
        this.queues.delete(queueKey)
      }
      release()
    }
    const { observeTurnStart, ...delivery } = written
    return observeTurnStart ? { ...delivery, prompt: await observeTurnStart() } : delivery
  }

  async submit(
    handle: string,
    ptyId: string,
    prompt: string,
    payload: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<RuntimeTerminalSend> {
    const generation = this.host.getLifecycleGeneration(ptyId)
    const signal = agentPromptObservationSignal(options)
    for (;;) {
      if (options.onPermission === 'wait') {
        await this.waitWhileBlocked(handle, ptyId, generation, options, signal)
      }
      try {
        const delivery = await this.serialize(ptyId, generation, signal, async () => {
          this.host.assertHandleTargetsPty(handle, ptyId)
          this.writability.assertGeneration(ptyId, generation)
          this.writability.assertExpectedBinding(handle, options.expectedBinding)
          return await this.host.write(handle, ptyId, generation, payload, {
            ...options,
            promptForSchedule: prompt
          })
        })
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
  private waitWhileBlocked(
    handle: string,
    ptyId: string,
    generation: number,
    options: RuntimeAgentPromptWriteOptions,
    signal: AbortSignal | undefined
  ): Promise<void> {
    const paneKey = this.host.getPaneKey(handle)
    return waitWhileAgentPromptBlocked({
      isBlocked: () => {
        this.writability.assertGeneration(ptyId, generation)
        this.writability.assertExpectedBinding(handle, options.expectedBinding)
        const activity = this.host.getActivity(handle, ptyId)
        return isAgentPromptPermissionBlocked(activity, activity)
      },
      refresh: () => this.restoredDialogs.refreshWait(handle, ptyId),
      ...(paneKey
        ? {
            subscribeStatus: (wake: () => void) =>
              this.host.subscribeTransitions((change) => {
                if (change.paneKey === paneKey) {
                  wake()
                }
              })
          }
        : {}),
      subscribeExit: (exited) => this.host.subscribeToExit(ptyId, exited),
      signal
    })
  }
}
