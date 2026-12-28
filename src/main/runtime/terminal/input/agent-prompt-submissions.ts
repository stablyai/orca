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
  ): Promise<{ submits: number; bytesWritten: number; prompt?: RuntimeTerminalPromptDelivery }>
}

/** Submits prompts one at a time per terminal, holding one back while the agent asks for permission. */
export class AgentPromptSubmissions {
  private readonly queues = new Map<string, PrioritySemaphore>()

  constructor(
    private readonly host: AgentPromptSubmissionsHost,
    private readonly writability: AgentPromptWritability,
    private readonly restoredDialogs: RestoredAgentDialogs
  ) {}

  async serialize<T>(
    ptyId: string,
    generation: number,
    signal: AbortSignal | undefined,
    submit: () => Promise<T>
  ): Promise<T> {
    assertAgentPromptRequestActive(signal)
    const queueKey = `${ptyId}\u0000${generation}`
    const queue = this.queues.get(queueKey) ?? new PrioritySemaphore(1)
    this.queues.set(queueKey, queue)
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
        this.queues.delete(queueKey)
      }
      release()
    }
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
