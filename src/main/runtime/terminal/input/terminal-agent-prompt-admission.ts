import { AgentPromptPermissionReturnedError } from './agent-prompt-permission-hold'
import type {
  AgentPromptActivity,
  AgentPromptWaitTextCache
} from './agent-prompt-submission-verification'
import type {
  AgentPromptExpectedBinding,
  RuntimeAgentPromptWriteOptions
} from './agent-prompt-write-options'
import { assertAgentPromptRequestActive, waitForAgentPromptPromise } from './agent-prompt-signals'
import { OrcaRuntimeWithResubmitHeldAgentPrompt } from './terminal-agent-prompt-resubmit'
import { isHeadlessScreenLagging } from '../wait/blocked-tail-screen-clear'
import { assertTerminalInputAdmitted } from './terminal-input-admission'

export abstract class OrcaRuntimeWithAgentPromptAdmission extends OrcaRuntimeWithResubmitHeldAgentPrompt {
  protected createAgentPromptWritabilityGuard(
    handle: string,
    ptyId: string,
    generation: number,
    incarnationId: string | null | undefined,
    options: Pick<RuntimeAgentPromptWriteOptions, 'expectedBinding' | 'beforeWrite' | 'inputSource'>
  ): {
    assertWritable: (signal: AbortSignal) => void
    beforeWrite: (signal: AbortSignal) => Promise<void>
  } {
    const assertWritable = (signal: AbortSignal): void => {
      assertAgentPromptRequestActive(signal)
      assertTerminalInputAdmitted(this, ptyId, options.inputSource)
      this.assertAgentPromptGeneration(ptyId, generation)
      this.assertLiveTerminalHandleTargetsPty(handle, ptyId)
      if (incarnationId != null && this.ptysById.get(ptyId)?.incarnationId !== incarnationId) {
        throw new Error('terminal_handle_stale')
      }
      this.assertAgentPromptExpectedBinding(handle, options.expectedBinding)
      if (this.isPtyStopRequested(ptyId)) {
        throw new Error('terminal_not_writable')
      }
    }
    const beforeWrite = async (signal: AbortSignal): Promise<void> => {
      assertWritable(signal)
      await waitForAgentPromptPromise(
        Promise.resolve().then(() => {
          assertWritable(signal)
          return options.beforeWrite?.(ptyId)
        }),
        signal
      )
      assertWritable(signal)
    }
    return { assertWritable, beforeWrite }
  }

  protected assertAgentPromptExpectedBinding(
    handle: string,
    expected: AgentPromptExpectedBinding | undefined
  ): void {
    if (!expected) {
      return
    }
    const current = this.getTerminalPromptRequestBinding(handle)
    if (
      current.ptyId !== expected.ptyId ||
      current.processIncarnation !== expected.processIncarnation
    ) {
      throw new Error('terminal_handle_stale')
    }
  }

  /** Under `wait`, a pre-paste refusal is the hold's to resume rather than the caller's to see. */
  protected throwIfAgentPromptPermissionReturned(
    baseline: AgentPromptActivity,
    current: AgentPromptActivity
  ): void {
    if (this.isAgentPromptPermissionBlocked(baseline, current)) {
      throw new AgentPromptPermissionReturnedError()
    }
  }

  /** Wait for a lagging headless screen before refusing a prompt on stale tail text (#55072). */
  protected async createAgentPromptPermissionGuard(
    handle: string,
    ptyId: string,
    admissionSignal: AbortSignal,
    onPermission?: RuntimeAgentPromptWriteOptions['onPermission']
  ): Promise<{
    baseline: AgentPromptActivity
    /** Asserts safe synchronously when caught up; returns a catch-up promise only when lagging. */
    checkSafe: () => Promise<void> | null
    assertSafe: (current?: AgentPromptActivity) => void
    catchUpIfLagging: (
      current: AgentPromptActivity,
      signal: AbortSignal,
      waitTextCache?: AgentPromptWaitTextCache
    ) => Promise<void> | null
    assertSubmitSafe: (current: AgentPromptActivity) => void
  }> {
    const needsCatchUp = (
      guardBaseline: AgentPromptActivity | null,
      current: AgentPromptActivity
    ): boolean =>
      current.status === 'permission' &&
      (guardBaseline === null || current.permissionSequence <= guardBaseline.permissionSequence) &&
      isHeadlessScreenLagging(this.headlessTerminals.get(ptyId), this.getPtyOutputSequence(ptyId))
    const catchUp = async (
      signal: AbortSignal,
      waitTextCache?: AgentPromptWaitTextCache
    ): Promise<void> => {
      await waitForAgentPromptPromise(this.readCurrentTerminalWaitScreen(ptyId), signal)
      if (waitTextCache) {
        waitTextCache.waitText = undefined
      }
    }
    let baseline = this.getAgentPromptActivity(handle, ptyId)
    if (needsCatchUp(null, baseline)) {
      await catchUp(admissionSignal)
      baseline = this.getAgentPromptActivity(handle, ptyId)
    }
    const assertSafe = (current = this.getAgentPromptActivity(handle, ptyId)): void => {
      if (onPermission === 'wait') {
        this.throwIfAgentPromptPermissionReturned(baseline, current)
      }
      this.assertAgentPromptPermissionSafe(baseline, current)
    }
    assertSafe(baseline)
    return {
      baseline,
      checkSafe: () => {
        const current = this.getAgentPromptActivity(handle, ptyId)
        if (needsCatchUp(baseline, current)) {
          return catchUp(admissionSignal)
        }
        assertSafe(current)
        return null
      },
      assertSafe,
      catchUpIfLagging: (current, signal, waitTextCache) =>
        needsCatchUp(baseline, current) ? catchUp(signal, waitTextCache) : null,
      assertSubmitSafe: (current) => {
        this.assertAgentPromptPermissionSafe(baseline, current)
      }
    }
  }
}
