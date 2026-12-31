import { AgentPromptAttempt, type AgentPromptSubmission } from './agent-prompt-attempt'
import type { AgentPromptControls } from './agent-prompt-controls'
import {
  agentPromptObservationSignal,
  assertAgentPromptRequestActive,
  createAgentPromptSignals,
  holdForLaunchComposer
} from './agent-prompt-signals'
import {
  buildAcceptedAgentPromptDelivery,
  resolveAgentPromptEffectTimeoutMs,
  verifyAgentPromptSubmission
} from './agent-prompt-submission-verification'
import type { AgentPromptSubmissionsHost, WrittenAgentPrompt } from './agent-prompt-submissions'
import { registerAgentPromptTurnWatch } from './agent-prompt-turn-watch'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import { isShellInFront } from './terminal-command-paint-record'
import type { TerminalInputDeps } from './terminal-input-contract'

/** Pastes a prompt into an agent's terminal, presses Enter and sees that the agent took it. */
export class AgentPromptWriter {
  constructor(
    private readonly deps: TerminalInputDeps,
    private readonly controls: AgentPromptControls
  ) {}

  /** Every prompt write judges a restored permission wait on the screen as it is now (#35962). */
  write(...args: Parameters<AgentPromptSubmissionsHost['write']>): Promise<WrittenAgentPrompt> {
    const [handle, ptyId] = args
    const write = () => this.pasteAndSubmit(...args)
    return this.deps.agents.restoredAgentDialogs.refreshWait(handle, ptyId)?.then(write) ?? write()
  }

  private async pasteAndSubmit(
    handle: string,
    ptyId: string,
    generation: number,
    pastePayload: string,
    options: RuntimeAgentPromptWriteOptions
  ): Promise<WrittenAgentPrompt> {
    const { records, agents, startupPrompts } = this.deps
    const { writability, permissionGuards, promptFiles } = this.controls
    const observationSignal = agentPromptObservationSignal(options)
    assertAgentPromptRequestActive(observationSignal)
    writability.assertGeneration(ptyId, generation)
    const lifecycleSignal = records.ptyGenerations.signal(ptyId)
    const signals = createAgentPromptSignals(observationSignal, options.signal, lifecycleSignal)
    const incarnationId = records.ptysById.get(ptyId)?.incarnationId
    const hold = options.composerReady ? undefined : startupPrompts().launchComposerReady(ptyId)
    const prePasteSignal = await holdForLaunchComposer(
      hold?.catch(() => {}),
      signals,
      () => writability.assertGeneration(ptyId, generation)
    )
    const permission = await permissionGuards.create(handle, ptyId, prePasteSignal, options)
    // Its refusal comes after the guards', which a sender may wait out.
    await hold
    const attempt = new AgentPromptAttempt(
      this.deps,
      this.controls,
      { handle, ptyId, generation },
      incarnationId,
      { ...signals, prePasteSignal, lifecycleSignal },
      permission,
      options
    )

    let submission: AgentPromptSubmission
    try {
      await attempt.checkProcessBeforePaste()
      const safeToPrepare = attempt.checkPermission()
      if (safeToPrepare) {
        await safeToPrepare
      }
      attempt.usePrepared(await attempt.prepareWrite(pastePayload))
      const safeToPaste = attempt.checkPermission()
      if (safeToPaste) {
        await safeToPaste
      }
      options.assertContinuation?.()
      attempt.paste()
      submission = attempt.joinsPasteFrame ? attempt.settleJoinedSubmit() : await attempt.submit()
    } catch (error) {
      attempt.discardUnreadPromptFile()
      writability.assertGeneration(ptyId, generation)
      throw error
    } finally {
      attempt.disposeRenderGate()
    }

    const { baseline, withheldFor } = submission
    let submits = withheldFor ? 0 : 1
    const agent = agents.getPtyAgent(ptyId)
    // Why omp again: the joined write follows the program in front and the retry the launched one, so
    // OMP run in another agent's pane keeps its one Enter.
    if (submits > 0 && !options.skipSubmitRetry && (!attempt.joinsPasteFrame || agent === 'omp')) {
      submits += await attempt.resubmitWhileHeld(baseline, agent)
    }
    const bytesWritten =
      attempt.write.pasteByteLength * submission.pasteWrites + attempt.submitByteLength * submits
    if (bytesWritten > 0) {
      await options.afterWrite?.(ptyId)
    }

    const effectTimeoutMs = resolveAgentPromptEffectTimeoutMs(agents.getPtyAgent(ptyId))
    const { requestId } = options
    if (options.acceptQueued && requestId) {
      const written = { submits, bytesWritten }
      return this.acceptQueued(attempt, submission, written, requestId, {
        signal: observationSignal,
        timeoutMs: options.observationTimeoutMs ?? effectTimeoutMs
      })
    }
    let queuedBehindTurn = baseline.status === 'working'
    await verifyAgentPromptSubmission({
      baseline,
      readActivity: attempt.readActivity,
      isEarlierPromptTurn: (from, to) => {
        const earlier = attempt.isEarlierPromptTurn(from, to)
        queuedBehindTurn ||= earlier
        return earlier
      },
      timeoutMs: effectTimeoutMs,
      signal: observationSignal
    })
    promptFiles.markTurnStarted(attempt.write.filePath, !withheldFor && !queuedBehindTurn)
    return { submits, bytesWritten }
  }

  /** Reports the input accepted at once; the turn is watched for later, outside the write queue. */
  private acceptQueued(
    attempt: AgentPromptAttempt,
    { baseline, pastedAt, enteredAt, renderWait, withheldFor }: AgentPromptSubmission,
    written: { submits: number; bytesWritten: number },
    requestId: string,
    watch: { signal: AbortSignal | undefined; timeoutMs: number }
  ): WrittenAgentPrompt {
    const { correlation, promptFiles, readBinding, receipts } = this.controls
    const { handle, ptyId, generation } = attempt.target
    const pty = this.deps.records.ptysById.get(ptyId)
    const { settlementAgent, inputAccepted } = buildAcceptedAgentPromptDelivery({
      requestId,
      foregroundAgent: pty?.foregroundAgent,
      launchAgent:
        pty?.launchAgent ?? (pty && !isShellInFront(pty) ? pty.launchCommandAgent : null),
      processIncarnation: readBinding(handle).processIncarnation,
      generation,
      baseline,
      submit: { pastedAt, renderWait, ...(withheldFor ? { withheldFor } : { enteredAt }) },
      reportsStatus: receipts.hasCurrentStatusReport(handle, ptyId)
    })
    const { bytesWritten } = written
    attempt.options.onInputAccepted?.({
      handle,
      accepted: true,
      bytesWritten,
      prompt: inputAccepted
    })
    // Without an agent that reports its turns nobody can prove the submit; that must not fail a Dispatch.
    if (!settlementAgent || withheldFor) {
      return { ...written, prompt: inputAccepted }
    }
    const observeTurnStart = registerAgentPromptTurnWatch({
      correlation,
      ptyId,
      dueEdgeBeforeWrite: attempt.dueEdgeBeforeWrite,
      inputAccepted,
      baseline,
      readActivity: attempt.readActivity,
      markTurnStarted: () => promptFiles.markTurnStarted(attempt.write.filePath),
      ...watch
    })
    return { ...written, prompt: inputAccepted, observeTurnStart }
  }
}
