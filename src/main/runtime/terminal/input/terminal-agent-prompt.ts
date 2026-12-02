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
  getTerminalPasteIngestMs,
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
    const permissionBaseline = this.getAgentPromptActivity(handle, ptyId)
    const assertPermissionSafe = (current = this.getAgentPromptActivity(handle, ptyId)): void => {
      if (options.onPermission === 'wait') {
        this.throwIfAgentPromptPermissionReturned(permissionBaseline, current)
      }
      this.assertAgentPromptPermissionSafe(permissionBaseline, current)
    }
    assertPermissionSafe(permissionBaseline)
    const writeHostPlatform = this.getPtyWriteHostPlatform(ptyId)
    const pty = this.ptysById.get(ptyId)
    // OMP needs paste and submit in one write; the foreground consumer wins, with launchAgent only a startup fallback.
    const submitWithPaste = agentPromptSubmitJoinsPasteFrame(
      pty?.foregroundAgent ?? pty?.launchAgent
    )
    const pasteByteLength = Buffer.byteLength(pastePayload, 'utf8')
    const pasteIngestMs = getTerminalPasteIngestMs(writeHostPlatform, pasteByteLength)
    // A ready Claude composer never settles this gate, adding its full 8s cap; desktop paste submits in about 2s.
    const renderGate = options.composerReady
      ? null
      : this.createAgentPromptRenderGate(ptyId, pasteIngestMs, options.promptForSchedule)
    const waitTextCache: AgentPromptWaitTextCache = {}
    const preSubmitBaseline = submitWithPaste
      ? this.getAgentPromptActivity(handle, ptyId, waitTextCache)
      : undefined
    const incarnationId = pty?.incarnationId
    const lifecycleSignal = this.getPtyLifecycleSignal(ptyId)
    const deliverySignal = options.signal
      ? AbortSignal.any([options.signal, lifecycleSignal])
      : lifecycleSignal
    const admissionSignal = observationSignal
      ? AbortSignal.any([observationSignal, deliverySignal])
      : deliverySignal
    const assertWritable = (signal: AbortSignal): void => {
      assertAgentPromptRequestActive(signal)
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
    let baseline: AgentPromptActivity
    let pastedAt = 0
    let enteredAt = 0
    let renderWait: RuntimeTerminalPromptSubmit['renderWait']
    let withheldFor: RuntimeTerminalPromptSubmitHold | null = null
    let activeWrite: ResolvedTerminalAgentPromptWrite
    let stagedFilePath: string | null = null
    try {
      await beforeWrite(admissionSignal)
      assertWritable(admissionSignal)
      assertPermissionSafe()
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
      if (activeWrite.filePath) {
        stagedFilePath = activeWrite.filePath
        assertWritable(admissionSignal)
        assertPermissionSafe()
      }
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
        withheldFor = await this.guardAgentPromptSubmit(
          handle,
          ptyId,
          { ...options, promptForSchedule: activeWrite.prompt },
          {
            permissionBaseline,
            pastedAt,
            signal: deliverySignal,
            beforeWrite: lastWrite
          }
        )
      }
      assertWritable(deliverySignal)
      baseline = preSubmitBaseline ?? this.getAgentPromptActivity(handle, ptyId, waitTextCache)
      // A withheld Enter leaves the pasted brief for the caller to report, not a failed send.
      if (!withheldFor) {
        this.assertAgentPromptPermissionSafe(permissionBaseline, baseline)
      }
      if (!submitWithPaste && !withheldFor) {
        if (!this.ptyController?.write(ptyId, AGENT_PROMPT_SUBMIT, options.inputKind)) {
          throw new Error(options.suffixFailureError ?? 'terminal_not_writable')
        }
        enteredAt = Date.now()
        options.onSubmitWritten?.()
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
              prompt: activeWrite.prompt,
              heldBudgetMs: getAgentPromptHeldSubmitBudgetMs(
                writeHostPlatform,
                this.getPtyAgent(ptyId),
                activeWrite.pastePayload
              )
            }
          ))
    const bytesWritten = activeWrite.pasteByteLength + submits
    const effectTimeoutMs = resolveAgentPromptEffectTimeoutMs(this.getPtyAgent(ptyId))
    if (!options.acceptQueued || !options.requestId) {
      await verifyAgentPromptSubmission({
        baseline,
        readActivity: () => this.getAgentPromptActivity(handle, ptyId, waitTextCache),
        timeoutMs: effectTimeoutMs,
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
