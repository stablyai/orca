import {
  agentPromptObservationSignal,
  assertAgentPromptRequestActive,
  waitForAgentPromptDelay,
  waitForAgentPromptPromise
} from './agent-prompt-signals'
import { assertTerminalInputAdmitted } from './terminal-input-admission'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import type {
  RuntimeTerminalPromptDelivery,
  RuntimeTerminalPromptSubmit,
  RuntimeTerminalPromptSubmitHold
} from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'

import {
  AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS,
  AGENT_PROMPT_SUBMIT,
  agentPromptSubmitJoinsPasteFrame,
  getAgentPromptHeldSubmitBudgetMs,
  getAgentPromptSubmitDelayMs,
  resolveAgentPromptSubmitDelayForAgent
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'

import {
  type AgentPromptActivity,
  type AgentPromptWaitTextCache,
  buildAcceptedAgentPromptDelivery,
  resolveAgentPromptEffectTimeoutMs,
  verifyAgentPromptSubmission
} from './agent-prompt-submission-verification'
import { OrcaRuntimeWithAgentPromptWriteGuards } from './terminal-agent-prompt-guards'
import type { OrcaRuntimeWithCreateAgentPromptRenderGate } from './terminal-agent-prompt-render'
import {
  discardWindowsAntigravityPromptFile,
  prepareWindowsAntigravityPromptWrite,
  type ResolvedTerminalAgentPromptWrite
} from './windows-antigravity-prompt-file'

export abstract class OrcaRuntimeWithWriteTerminalAgentPrompt extends OrcaRuntimeWithAgentPromptWriteGuards {
  protected abstract createAgentPromptRenderGate(
    ...args: Parameters<OrcaRuntimeWithCreateAgentPromptRenderGate['createAgentPromptRenderGate']>
  ): ReturnType<OrcaRuntimeWithCreateAgentPromptRenderGate['createAgentPromptRenderGate']>

  protected async writeTerminalAgentPrompt(
    handle: string,
    ptyId: string,
    generation: number,
    pastePayload: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<{ submits: number; bytesWritten: number; prompt?: RuntimeTerminalPromptDelivery }> {
    const observationSignal = agentPromptObservationSignal(options)
    assertAgentPromptRequestActive(observationSignal)
    this.assertAgentPromptGeneration(ptyId, generation)
    const lifecycleSignal = this.getPtyLifecycleSignal(ptyId)
    const deliverySignal = options.signal
      ? AbortSignal.any([options.signal, lifecycleSignal])
      : lifecycleSignal
    const admissionSignal = observationSignal
      ? AbortSignal.any([observationSignal, deliverySignal])
      : deliverySignal
    const incarnationId = this.ptysById.get(ptyId)?.incarnationId
    const permission = await this.createAgentPromptPermissionGuard(
      handle,
      ptyId,
      admissionSignal,
      options.onPermission
    )
    const permissionBaseline = permission.baseline
    const writeHostPlatform = this.getPtyWriteHostPlatform(ptyId)
    const pty = this.ptysById.get(ptyId)
    // OMP needs paste and submit in one write; the foreground consumer wins, with launchAgent only a startup fallback.
    const submitWithPaste = agentPromptSubmitJoinsPasteFrame(
      pty?.foregroundAgent ?? pty?.launchAgent
    )
    const waitTextCache: AgentPromptWaitTextCache = {}
    const preSubmitBaseline = submitWithPaste
      ? this.getAgentPromptActivity(handle, ptyId, waitTextCache)
      : undefined
    const { assertWritable, beforeWrite } = this.createAgentPromptWritabilityGuard(
      handle,
      ptyId,
      generation,
      incarnationId,
      options
    )
    let baseline: AgentPromptActivity
    let pastedAt = 0
    let enteredAt = 0
    let renderWait: RuntimeTerminalPromptSubmit['renderWait']
    let withheldFor: RuntimeTerminalPromptSubmitHold | null = null
    let activeWrite: ResolvedTerminalAgentPromptWrite
    let stagedFilePath: string | null = null
    let renderGate: ReturnType<
      OrcaRuntimeWithCreateAgentPromptRenderGate['createAgentPromptRenderGate']
    > = null
    try {
      await beforeWrite(admissionSignal)
      assertWritable(admissionSignal)
      const prepCatchUp = permission.checkSafe()
      if (prepCatchUp) {
        await prepCatchUp
        assertWritable(admissionSignal)
        permission.assertSafe()
      }
      activeWrite = await waitForAgentPromptPromise(
        prepareWindowsAntigravityPromptWrite({
          platform: writeHostPlatform,
          pty: this.ptysById.get(ptyId),
          pastePayload,
          prompt: options.promptForSchedule,
          inputKind: options.inputKind,
          signal: admissionSignal
        }),
        admissionSignal
      )
      stagedFilePath = activeWrite.filePath
      assertWritable(admissionSignal)
      const pasteCatchUp = permission.checkSafe()
      if (pasteCatchUp) {
        await pasteCatchUp
        assertWritable(admissionSignal)
        permission.assertSafe()
      }
      // Build renderGate after prompt rewrite so it waits on the actual written bytes and prompt text.
      // A ready Claude composer never settles this gate, adding its full 8s cap; desktop paste submits in about 2s.
      renderGate = options.composerReady
        ? null
        : this.createAgentPromptRenderGate(ptyId, activeWrite.pasteIngestMs, activeWrite.prompt)
      // Claude can lose the start of a large bracketed paste split across writes; send the whole frame together.
      renderGate?.arm()
      const initialWrite = submitWithPaste
        ? activeWrite.pastePayload + AGENT_PROMPT_SUBMIT
        : activeWrite.pastePayload
      assertTerminalInputAdmitted(this, ptyId, options.inputSource)
      if (!this.ptyController?.write(ptyId, initialWrite, options.inputKind)) {
        throw new Error('terminal_not_writable')
      }
      pastedAt = Date.now()
      if (submitWithPaste) {
        enteredAt = pastedAt
        options.onSubmitWritten?.()
      }
      let checkSubmitHoldNow:
        | ((current: AgentPromptActivity) => RuntimeTerminalPromptSubmitHold | null)
        | null = null
      if (!submitWithPaste) {
        // Once paste is accepted, only host cancellation can suppress its first Enter.
        if (renderGate) {
          renderWait = await waitForAgentPromptPromise(renderGate.wait(), deliverySignal)
        } else if (options.composerReady) {
          await waitForAgentPromptDelay(
            AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS + activeWrite.pasteIngestMs,
            deliverySignal
          )
        } else {
          // With no render gate (a flagged `claude --model opus`), a pending launch watch holds Enter until the composer mounts.
          const launchWatch = this.launchComposerReadyByPtyId.get(ptyId) ?? Promise.resolve(true)
          await waitForAgentPromptPromise(launchWatch, deliverySignal)
          const agent = this.getPtyAgent(ptyId)
          const submitDelayMs = activeWrite.prompt
            ? resolveAgentPromptSubmitDelayForAgent(writeHostPlatform, activeWrite.prompt, agent)
            : getAgentPromptSubmitDelayMs(writeHostPlatform, activeWrite.pasteByteLength)
          await waitForAgentPromptDelay(submitDelayMs, deliverySignal)
        }
        const lastWrite = (): Promise<void> =>
          beforeWrite(deliverySignal).catch((error: unknown) => {
            throw options.suffixFailureError ? new Error(options.suffixFailureError) : error
          })
        const submitGuard = await this.guardAgentPromptSubmit(
          handle,
          ptyId,
          { ...options, promptForSchedule: activeWrite.prompt },
          { permissionBaseline, pastedAt, signal: deliverySignal, beforeWrite: lastWrite }
        )
        withheldFor = submitGuard.held
        checkSubmitHoldNow = submitGuard.checkNow
      }
      assertWritable(deliverySignal)
      baseline = preSubmitBaseline ?? this.getAgentPromptActivity(handle, ptyId, waitTextCache)
      // A withheld Enter leaves the pasted brief for the caller to report, not a failed send.
      if (!submitWithPaste && !withheldFor) {
        const submitCatchUp = permission.catchUpIfLagging(baseline, deliverySignal, waitTextCache)
        if (submitCatchUp) {
          await submitCatchUp
          assertWritable(deliverySignal)
          baseline = this.getAgentPromptActivity(handle, ptyId, waitTextCache)
        }
        withheldFor = checkSubmitHoldNow?.(baseline) ?? null
        if (!withheldFor) {
          permission.assertSubmitSafe(baseline)
          if (!this.ptyController?.write(ptyId, AGENT_PROMPT_SUBMIT, options.inputKind)) {
            throw new Error(options.suffixFailureError ?? 'terminal_not_writable')
          }
          enteredAt = Date.now()
          options.onSubmitWritten?.()
        }
      }
    } catch (error) {
      if (stagedFilePath && pastedAt === 0) {
        void discardWindowsAntigravityPromptFile(stagedFilePath)
      }
      this.assertAgentPromptGeneration(ptyId, generation)
      throw error
    } finally {
      renderGate?.dispose()
    }
    // Why: a direct caller's wait is its deadline; orchestration keeps the worker-start cap.
    const callerWaitMs = options.requestId ? 0 : (options.observationTimeoutMs ?? 0)
    const submits = withheldFor
      ? 0
      : submitWithPaste
        ? 1
        : 1 +
          (await this.resubmitHeldAgentPromptForSend(
            ptyId,
            generation,
            {
              ...options,
              signal: admissionSignal,
              beforeWrite: () => beforeWrite(admissionSignal)
            },
            {
              baseline,
              readActivity: () => this.getAgentPromptActivity(handle, ptyId, waitTextCache),
              assertWritable: () => assertWritable(admissionSignal),
              prompt: activeWrite.prompt,
              heldBudgetMs: getAgentPromptHeldSubmitBudgetMs(
                writeHostPlatform,
                this.getPtyAgent(ptyId),
                activeWrite.pastePayload,
                callerWaitMs
              )
            }
          ))
    const bytesWritten = activeWrite.pasteByteLength + submits
    const effectTimeoutMs = resolveAgentPromptEffectTimeoutMs(this.getPtyAgent(ptyId))
    if (!options.acceptQueued || !options.requestId) {
      // Why shared: the caller's wait covers the retry too, so verification gets only what is left.
      await verifyAgentPromptSubmission({
        baseline,
        readActivity: () => this.getAgentPromptActivity(handle, ptyId, waitTextCache),
        timeoutMs:
          callerWaitMs > 0 ? Math.max(0, callerWaitMs - (Date.now() - pastedAt)) : effectTimeoutMs,
        signal: observationSignal
      })
      return { submits, bytesWritten }
    }
    const binding = this.getTerminalPromptRequestBinding(handle)
    const currentPty = this.ptysById.get(ptyId)
    const { settlementAgent, inputAccepted } = buildAcceptedAgentPromptDelivery({
      requestId: options.requestId,
      foregroundAgent: currentPty?.foregroundAgent,
      launchAgent: currentPty?.launchAgent,
      processIncarnation: binding.processIncarnation,
      generation,
      baseline,
      submit: withheldFor
        ? { pastedAt, renderWait, withheldFor }
        : { pastedAt, renderWait, enteredAt }
    })
    options.onInputAccepted?.({ handle, accepted: true, bytesWritten, prompt: inputAccepted })
    // Without a lifecycle verifier, report accepted input; inability to prove submission must not fail Dispatch.
    if (!settlementAgent || withheldFor) {
      return { submits, bytesWritten, prompt: inputAccepted }
    }
    this.registerAgentPromptRequest(
      ptyId,
      generation,
      options.requestId,
      baseline.workingSequence,
      baseline.explicitWorkingStartedAt
    )
    try {
      await verifyAgentPromptSubmission({
        baseline,
        readActivity: () => this.getAgentPromptActivity(handle, ptyId, waitTextCache),
        acceptTurnStart: (evidence) =>
          this.acceptAgentPromptTurnStart(
            ptyId,
            generation,
            options.requestId!,
            baseline.workingSequence,
            baseline.explicitWorkingStartedAt,
            evidence
          ),
        allowOutputEvidence: false,
        signal: observationSignal,
        timeoutMs: options.observationTimeoutMs ?? effectTimeoutMs
      })
      this.forgetAgentPromptRequest(ptyId, generation, options.requestId)
      return {
        submits,
        bytesWritten,
        prompt: {
          ...inputAccepted,
          stages: ['input_accepted', 'turn_started']
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'agent_prompt_stalled') {
        return { submits, bytesWritten, prompt: inputAccepted }
      }
      if (error instanceof Error && error.message === 'agent_prompt_blocked') {
        this.forgetAgentPromptRequest(ptyId, generation, options.requestId)
        return {
          submits,
          bytesWritten,
          prompt: { ...inputAccepted, observation: 'permission' }
        }
      }
      throw error
    }
  }
}
