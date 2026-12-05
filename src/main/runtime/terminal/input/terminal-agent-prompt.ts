import {
  agentPromptObservationSignal,
  assertAgentPromptRequestActive,
  createAgentPromptSignals,
  waitForAgentPromptPromise
} from './agent-prompt-signals'
import { deliverPastedAgentPromptSubmit } from './agent-prompt-submit-delivery'
import { assertTerminalInputAdmitted } from './terminal-input-admission'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import {
  buildAgentPromptSubmissionVerify,
  type AgentPromptSubmissionWritten
} from './agent-prompt-submission-receipt'
import type {
  RuntimeTerminalPromptSubmit,
  RuntimeTerminalPromptSubmitHold
} from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'

import {
  AGENT_PROMPT_SUBMIT,
  agentPromptSubmitJoinsPasteFrame,
  getAgentPromptHeldSubmitBudgetMs
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'

import {
  type AgentPromptActivity,
  type AgentPromptWaitTextCache,
  resolveAgentPromptEffectTimeoutMs
} from './agent-prompt-submission-verification'
import { OrcaRuntimeWithAgentPromptWriteGuards } from './terminal-agent-prompt-guards'
import type { OrcaRuntimeWithCreateAgentPromptRenderGate } from './terminal-agent-prompt-render'
import {
  prepareWindowsAntigravityPromptWrite,
  type ResolvedTerminalAgentPromptWrite
} from './windows-antigravity-prompt-file'
import { isShellInFront } from './terminal-command-paint-record'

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
  ): Promise<AgentPromptSubmissionWritten> {
    const observationSignal = agentPromptObservationSignal(options)
    assertAgentPromptRequestActive(observationSignal)
    this.assertAgentPromptGeneration(ptyId, generation)
    const lifecycleSignal = this.getPtyLifecycleSignal(ptyId)
    const { deliverySignal, admissionSignal } = createAgentPromptSignals(
      observationSignal,
      options.signal,
      lifecycleSignal
    )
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
    let baseline!: AgentPromptActivity
    let pastedAt = 0
    let pasteWrites = 0
    let enteredAt = 0
    let renderWait: RuntimeTerminalPromptSubmit['renderWait']
    let withheldFor: RuntimeTerminalPromptSubmitHold | null = null
    let activeWrite: ResolvedTerminalAgentPromptWrite
    let stagedFilePath: string | null = null
    let renderGate: ReturnType<
      OrcaRuntimeWithCreateAgentPromptRenderGate['createAgentPromptRenderGate']
    > = null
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
      const next = options.composerReady
        ? null
        : this.createAgentPromptRenderGate(ptyId, activeWrite.pasteIngestMs, activeWrite.prompt)
      next?.arm()
      return next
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
        baseline = preSubmitBaseline ?? this.getAgentPromptActivity(handle, ptyId, waitTextCache)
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
              this.guardAgentPromptSubmit(
                handle,
                ptyId,
                { ...options, promptForSchedule: activeWrite.prompt },
                {
                  permissionBaseline,
                  pastedAt: currentPastedAt,
                  signal: deliverySignal,
                  beforeWrite: lastWrite
                }
              ),
            assertWritable: () => assertWritable(deliverySignal),
            readActivity: () => this.getAgentPromptActivity(handle, ptyId, waitTextCache),
            catchUpPermissionIfLagging: (current) =>
              permission.catchUpIfLagging(current, deliverySignal, waitTextCache),
            assertSubmitSafe: (current) => permission.assertSubmitSafe(current),
            classifyAntigravityComposer: (current, screen) =>
              this.classifyAntigravityComposerBeforeSubmit(
                ptyId,
                options,
                permissionBaseline,
                current,
                screen
              ),
            rearmRenderGate: () => {
              renderGate = createArmedRenderGate()
              return renderGate
            },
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
      this.assertAgentPromptGeneration(ptyId, generation)
      throw error
    } finally {
      renderGate?.dispose()
    }
    const agent = this.getPtyAgent(ptyId)
    // Why: the joined write follows the foreground agent but the retry the launch agent, so OMP run in another agent's pane keeps one Enter.
    const submits = withheldFor
      ? 0
      : submitWithPaste && agent !== 'omp'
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
                agent,
                activeWrite.pastePayload
              )
            }
          ))
    const bytesWritten = activeWrite.pasteByteLength * pasteWrites + submits
    const effectTimeoutMs = resolveAgentPromptEffectTimeoutMs(this.getPtyAgent(ptyId))
    // The post-write watch runs off the per-PTY queue, so a long watch never holds a later prompt (#57417).
    const verifySubmission = buildAgentPromptSubmissionVerify({
      baseline,
      readActivity: () => this.getAgentPromptActivity(handle, ptyId, waitTextCache),
      timeoutMs: effectTimeoutMs,
      signal: observationSignal,
      submits,
      bytesWritten,
      promptFile: {
        track: (confirmed) =>
          this.windowsAntigravityPromptFiles.markTurnStarted(stagedFilePath, confirmed),
        baselineTurnStarted: !withheldFor && baseline.status !== 'working'
      },
      ...(options.acceptQueued && options.requestId
        ? {
            request: {
              handle,
              generation,
              requestId: options.requestId,
              onInputAccepted: options.onInputAccepted,
              observationTimeoutMs: options.observationTimeoutMs,
              withheld: withheldFor !== null,
              submit: withheldFor
                ? { pastedAt, renderWait, withheldFor }
                : { pastedAt, renderWait, enteredAt },
              readProcessIncarnation: () =>
                // The receipt reflects the process that took the write, not a handle re-read later (#57615).
                incarnationId ?? this.getTerminalPromptRequestBinding(handle).processIncarnation,
              readAgents: () => {
                const currentPty = this.ptysById.get(ptyId)
                return {
                  foregroundAgent: currentPty?.foregroundAgent ?? null,
                  launchAgent:
                    currentPty?.launchAgent ??
                    (currentPty && !isShellInFront(currentPty)
                      ? currentPty.launchCommandAgent
                      : null)
                }
              },
              registerRequest: () =>
                this.registerAgentPromptRequest(
                  ptyId,
                  generation,
                  options.requestId!,
                  baseline.workingSequence,
                  baseline.explicitWorkingStartedAt
                ),
              acceptTurnStart: (evidence) =>
                this.acceptAgentPromptTurnStart(
                  ptyId,
                  generation,
                  options.requestId!,
                  baseline.workingSequence,
                  baseline.explicitWorkingStartedAt,
                  evidence
                ),
              forgetRequest: () =>
                this.forgetAgentPromptRequest(ptyId, generation, options.requestId!)
            }
          }
        : {})
    })
    // Only a receipt watch runs off the queue: it alone carries request-scoped turn attribution, and
    // a long --wait-submit must not hold later prompts (#57417). A plain send keeps its bounded watch
    // inside its queue turn, so its evidence is never a later prompt's (#57615).
    if (options.deferSubmissionVerify && options.acceptQueued && options.requestId) {
      return { submits, bytesWritten, verify: verifySubmission }
    }
    return verifySubmission()
  }
}
