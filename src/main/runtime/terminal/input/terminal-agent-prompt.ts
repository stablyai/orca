import {
  agentPromptObservationSignal,
  assertAgentPromptRequestActive,
  createAgentPromptSignals,
  waitForAgentPromptPromise
} from './agent-prompt-signals'
import { deliverPastedAgentPromptSubmit } from './agent-prompt-submit-delivery'
import { assertTerminalInputAdmitted } from './terminal-input-admission'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import type {
  RuntimeTerminalPromptDelivery,
  RuntimeTerminalPromptSubmit,
  RuntimeTerminalPromptSubmitHold
} from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import {
  agentPromptSubmitJoinsPasteFrame,
  getAgentPromptHeldSubmitBudgetMs,
  AGENT_PROMPT_SUBMIT
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import type {
  AgentPromptActivity,
  AgentPromptWaitTextCache
} from './agent-prompt-submission-verification'
import {
  buildAcceptedAgentPromptDelivery,
  resolveAgentPromptEffectTimeoutMs,
  settleAcceptedAgentPromptDelivery,
  verifyAgentPromptSubmission
} from './agent-prompt-submission-verification'
import { OrcaRuntimeWithCreateAgentPromptRenderGate } from './terminal-agent-prompt-render'
import { prepareWindowsAntigravityPromptWrite } from './windows-antigravity-prompt-file'
import type { ResolvedTerminalAgentPromptWrite } from './windows-antigravity-prompt-file'
import { isShellInFront } from './terminal-command-paint-record'
import type { AgentPromptSubmissionsHost } from './agent-prompt-submissions'

export abstract class OrcaRuntimeWithWriteTerminalAgentPrompt extends OrcaRuntimeWithCreateAgentPromptRenderGate {
  /** Every prompt write judges a restored permission wait on the screen as it is now (#35962). */
  protected writeTerminalAgentPrompt(...args: Parameters<AgentPromptSubmissionsHost['write']>) {
    const [handle, ptyId] = args
    const write = () => this.pasteAndSubmitAgentPrompt(...args)
    return this.restoredAgentDialogs.refreshWait(handle, ptyId)?.then(write) ?? write()
  }

  private async pasteAndSubmitAgentPrompt(
    handle: string,
    ptyId: string,
    generation: number,
    pastePayload: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<{ submits: number; bytesWritten: number; prompt?: RuntimeTerminalPromptDelivery }> {
    const observationSignal = agentPromptObservationSignal(options)
    assertAgentPromptRequestActive(observationSignal)
    this.agentPromptWritability.assertGeneration(ptyId, generation)
    const lifecycleSignal = this.getPtyLifecycleSignal(ptyId)
    const { deliverySignal, admissionSignal } = createAgentPromptSignals(
      observationSignal,
      options.signal,
      lifecycleSignal
    )
    const incarnationId = this.ptysById.get(ptyId)?.incarnationId
    const permission = await this.agentPromptPermissionGuards.create(
      handle,
      ptyId,
      admissionSignal,
      options
    )
    const writeHostPlatform = this.getPtyWriteHostPlatform(ptyId)
    const pty = this.ptysById.get(ptyId)
    // OMP needs paste and submit in one write; the foreground consumer wins, with launchAgent only a startup fallback.
    const submitWithPaste = agentPromptSubmitJoinsPasteFrame(
      pty?.foregroundAgent ?? pty?.launchAgent
    )
    const waitTextCache: AgentPromptWaitTextCache = {}
    const readActivity = () => this.getAgentPromptActivity(handle, ptyId, waitTextCache)
    const preSubmitBaseline = submitWithPaste ? readActivity() : undefined
    const { assertWritable, beforeWrite } = this.agentPromptWritability.createGuard(
      handle,
      ptyId,
      generation,
      incarnationId,
      options
    )
    let baseline!: AgentPromptActivity
    let pastedAt = 0
    let pasteWrites = 0
    let enteredAt = 0
    let renderWait: RuntimeTerminalPromptSubmit['renderWait']
    let withheldFor: RuntimeTerminalPromptSubmitHold | null = null
    let activeWrite: ResolvedTerminalAgentPromptWrite
    let stagedFilePath: string | null = null
    let renderGate: ReturnType<typeof this.createAgentPromptRenderGate> = null
    const ensurePermissionSafe = (): Promise<void> | null => {
      assertWritable(admissionSignal)
      const catchUp = permission.checkSafe()
      if (!catchUp) {
        return null
      }
      return catchUp.then(() => {
        assertWritable(admissionSignal)
        permission.assertSafe()
      })
    }
    const createArmedRenderGate = () => {
      renderGate?.dispose()
      renderGate = options.composerReady
        ? null
        : this.createAgentPromptRenderGate(ptyId, activeWrite.pasteIngestMs, activeWrite.prompt)
      renderGate?.arm()
      return renderGate
    }
    try {
      await beforeWrite(admissionSignal)
      const prepSafe = ensurePermissionSafe()
      if (prepSafe) {
        await prepSafe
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
      const pasteSafe = ensurePermissionSafe()
      if (pasteSafe) {
        await pasteSafe
      }
      options.assertContinuation?.()
      // Build renderGate after prompt rewrite so it waits on the actual written bytes and prompt text.
      renderGate = createArmedRenderGate()
      const initialWrite = submitWithPaste
        ? activeWrite.pastePayload + AGENT_PROMPT_SUBMIT
        : activeWrite.pastePayload
      assertTerminalInputAdmitted(this, ptyId, options.inputSource)
      if (!this.ptyController?.write(ptyId, initialWrite, options.inputKind)) {
        throw new Error('terminal_not_writable')
      }
      pastedAt = Date.now()
      pasteWrites = 1
      this.windowsAntigravityPromptFiles.track(ptyId, stagedFilePath)
      if (submitWithPaste) {
        enteredAt = pastedAt
        options.onSubmitWritten?.()
        assertWritable(deliverySignal)
        baseline = preSubmitBaseline ?? readActivity()
      } else {
        const lastWrite = (): Promise<void> =>
          beforeWrite(deliverySignal).catch((error: unknown) => {
            throw options.suffixFailureError ? new Error(options.suffixFailureError) : error
          })
        ;({ baseline, pastedAt, pasteWrites, enteredAt, renderWait, withheldFor } =
          await deliverPastedAgentPromptSubmit({
            initialPastedAt: pastedAt,
            renderGate,
            composerReady: options.composerReady,
            pasteIngestMs: activeWrite.pasteIngestMs,
            pasteByteLength: activeWrite.pasteByteLength,
            prompt: activeWrite.prompt,
            writeHostPlatform,
            signal: deliverySignal,
            suffixFailureError: options.suffixFailureError,
            readAgent: () => this.getPtyAgent(ptyId),
            readLaunchWatch: () =>
              this.launchComposerReadyByPtyId.get(ptyId) ?? Promise.resolve(true),
            guardSubmit: (currentPastedAt) =>
              this.agentPromptSubmitHolds.guardSubmit(
                handle,
                ptyId,
                { ...options, promptForSchedule: activeWrite.prompt },
                {
                  permissionBaseline: permission.baseline,
                  pastedAt: currentPastedAt,
                  signal: deliverySignal,
                  beforeWrite: lastWrite
                }
              ),
            assertWritable: () => assertWritable(deliverySignal),
            readActivity,
            catchUpPermissionIfLagging: (current) =>
              permission.catchUpIfLagging(current, deliverySignal, waitTextCache),
            assertSubmitSafe: (current) => permission.assertSubmitSafe(current),
            classifyAntigravityComposer: (current, screen) =>
              this.agentPromptSubmitHolds.classifyAntigravityComposer(
                ptyId,
                options,
                permission.baseline,
                current,
                screen
              ),
            rearmRenderGate: createArmedRenderGate,
            writePaste: () => {
              assertTerminalInputAdmitted(this, ptyId, options.inputSource)
              return Boolean(
                this.ptyController?.write(ptyId, activeWrite.pastePayload, options.inputKind)
              )
            },
            writeSubmit: (bytes) =>
              Boolean(this.ptyController?.write(ptyId, bytes, options.inputKind)),
            onSubmitWritten: options.onSubmitWritten
          }))
      }
    } catch (error) {
      if (stagedFilePath && (pastedAt === 0 || lifecycleSignal.aborted)) {
        void this.windowsAntigravityPromptFiles.discardFile(stagedFilePath)
      }
      this.agentPromptWritability.assertGeneration(ptyId, generation)
      throw error
    } finally {
      renderGate?.dispose()
    }
    const agent = this.getPtyAgent(ptyId)
    // Why: the joined write follows the foreground agent but the retry the launch agent, so OMP run in another agent's pane keeps one Enter.
    const submits = withheldFor
      ? 0
      : options.skipSubmitRetry || (submitWithPaste && agent !== 'omp')
        ? 1
        : 1 +
          (await this.heldPromptRetries.resubmitForSend(
            ptyId,
            generation,
            {
              ...options,
              signal: admissionSignal,
              beforeWrite: () => beforeWrite(admissionSignal)
            },
            {
              baseline,
              readActivity,
              assertWritable: () => {
                assertWritable(admissionSignal)
                options.assertContinuation?.()
              },
              prompt: activeWrite.prompt,
              heldBudgetMs: getAgentPromptHeldSubmitBudgetMs(
                writeHostPlatform,
                agent,
                activeWrite.pastePayload
              )
            }
          ))
    const bytesWritten = activeWrite.pasteByteLength * pasteWrites + submits
    if (bytesWritten > 0) {
      await options.afterWrite?.(ptyId)
    }
    const effectTimeoutMs = resolveAgentPromptEffectTimeoutMs(this.getPtyAgent(ptyId))
    if (!options.acceptQueued || !options.requestId) {
      await verifyAgentPromptSubmission({
        baseline,
        readActivity,
        timeoutMs: effectTimeoutMs,
        signal: observationSignal
      })
      const turnStarted = !withheldFor && baseline.status !== 'working'
      this.windowsAntigravityPromptFiles.markTurnStarted(stagedFilePath, turnStarted)
      return { submits, bytesWritten }
    }
    const currentPty = this.ptysById.get(ptyId)
    const { settlementAgent, inputAccepted } = buildAcceptedAgentPromptDelivery({
      requestId: options.requestId,
      foregroundAgent: currentPty?.foregroundAgent,
      launchAgent:
        currentPty?.launchAgent ??
        (currentPty && !isShellInFront(currentPty) ? currentPty.launchCommandAgent : null),
      processIncarnation: this.getTerminalPromptRequestBinding(handle).processIncarnation,
      generation,
      baseline,
      submit: { pastedAt, renderWait, ...(withheldFor ? { withheldFor } : { enteredAt }) },
      reportsStatus: this.agentPromptReceipts.hasCurrentStatusReport(handle, ptyId)
    })
    options.onInputAccepted?.({ handle, accepted: true, bytesWritten, prompt: inputAccepted })
    // Without a lifecycle verifier, report accepted input; inability to prove submission must not fail Dispatch.
    if (!settlementAgent || withheldFor) {
      return { submits, bytesWritten, prompt: inputAccepted }
    }
    this.agentPromptCorrelation.register(ptyId, {
      generation,
      requestId: options.requestId,
      baselineWorkingSequence: baseline.workingSequence,
      baselineExplicitWorkingStartedAt: baseline.explicitWorkingStartedAt
    })
    const prompt = await settleAcceptedAgentPromptDelivery({
      inputAccepted,
      baseline,
      readActivity,
      acceptTurnStart: (evidence) =>
        this.agentPromptCorrelation.acceptTurnStart(
          ptyId,
          generation,
          options.requestId!,
          baseline.workingSequence,
          baseline.explicitWorkingStartedAt,
          evidence
        ),
      forgetRequest: () =>
        this.agentPromptCorrelation.forget(ptyId, generation, options.requestId!),
      markTurnStarted: () => this.windowsAntigravityPromptFiles.markTurnStarted(stagedFilePath),
      signal: observationSignal,
      timeoutMs: options.observationTimeoutMs ?? effectTimeoutMs
    })
    return { submits, bytesWritten, prompt }
  }
}
