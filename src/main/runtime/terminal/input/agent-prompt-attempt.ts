import {
  AGENT_PROMPT_SUBMIT,
  agentPromptSubmitJoinsPasteFrame,
  getAgentPromptHeldSubmitBudgetMs
} from '#shared/agent-launch/startup/agent-prompt-injection'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { readAgentSubmitInput } from './agent-submit-input'
import type { DueEdge } from './agent-prompt-due-edges'
import type { AgentPromptControls } from './agent-prompt-controls'
import type { AgentPromptPermissionGuards } from './agent-prompt-permission-guards'
import { type AgentPromptRenderGate, createAgentPromptRenderGate } from './agent-prompt-render-gate'
import { waitForAgentPromptPromise } from './agent-prompt-signals'
import type {
  AgentPromptActivity,
  AgentPromptWaitTextCache
} from './agent-prompt-submission-verification'
import { deliverPastedAgentPromptSubmit } from './agent-prompt-submit-delivery'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import { resolvePtyWriteHostPlatform } from './pty-write-host-platform'
import { assertTerminalInputAdmitted } from './terminal-input-admission'
import type { TerminalInputDeps } from './terminal-input-contract'
import {
  prepareWindowsAntigravityPromptWrite,
  type ResolvedTerminalAgentPromptWrite
} from './windows-antigravity-prompt-file'

export type AgentPromptTarget = { handle: string; ptyId: string; generation: number }

export type AgentPromptAttemptSignals = {
  /** Until Enter is written: the caller's cancel or the process's end stops it. */
  deliverySignal: AbortSignal
  /** For later Enter retries: also ends when the caller stops watching. */
  admissionSignal: AbortSignal
  /** For everything up to the paste: `admissionSignal`, or `deliverySignal` once a launch held it. */
  prePasteSignal: AbortSignal
  lifecycleSignal: AbortSignal
}

export type AgentPromptSubmission = Awaited<ReturnType<typeof deliverPastedAgentPromptSubmit>>

/** One prompt on its way into one terminal: its guards, its paste and its Enter. */
export class AgentPromptAttempt {
  /** OMP needs the paste and its Enter in one write. */
  readonly joinsPasteFrame: boolean
  readonly dueEdgeBeforeWrite: DueEdge | undefined
  private readonly writeHostPlatform: NodeJS.Platform
  private readonly baselineBeforePaste: AgentPromptActivity | undefined
  private readonly guard: ReturnType<AgentPromptControls['writability']['createGuard']>
  private readonly waitTextCache: AgentPromptWaitTextCache = {}
  private preparedWrite: ResolvedTerminalAgentPromptWrite | null = null
  private renderGate: AgentPromptRenderGate | null = null
  private pastedAt = 0
  private submitInput = AGENT_PROMPT_SUBMIT

  constructor(
    private readonly deps: TerminalInputDeps,
    private readonly controls: AgentPromptControls,
    readonly target: AgentPromptTarget,
    incarnationId: string | null | undefined,
    private readonly signals: AgentPromptAttemptSignals,
    private readonly permission: Awaited<ReturnType<AgentPromptPermissionGuards['create']>>,
    readonly options: RuntimeAgentPromptWriteOptions
  ) {
    const { handle, ptyId, generation } = target
    const pty = deps.records.ptysById.get(ptyId)
    this.writeHostPlatform = resolvePtyWriteHostPlatform(pty)
    // The program in front reads the bytes; what was launched stands in for it only during startup.
    this.joinsPasteFrame = agentPromptSubmitJoinsPasteFrame(
      pty?.foregroundAgent ?? pty?.launchAgent
    )
    this.dueEdgeBeforeWrite = controls.correlation.dueEdge(ptyId)
    this.baselineBeforePaste = this.joinsPasteFrame ? this.readActivity() : undefined
    this.guard = controls.writability.createGuard(handle, ptyId, generation, incarnationId, options)
  }

  /** What was written, which can differ from what was asked: a long prompt may become a file reference. */
  get write(): ResolvedTerminalAgentPromptWrite {
    if (!this.preparedWrite) {
      throw new Error('agent prompt write used before it was prepared')
    }
    return this.preparedWrite
  }

  readonly readActivity = (): AgentPromptActivity =>
    this.controls.readActivity(this.target.handle, this.target.ptyId, this.waitTextCache)

  readonly isEarlierPromptTurn = (from: AgentPromptActivity, to: AgentPromptActivity): boolean =>
    this.controls.correlation.isEarlierPromptTurn(this.target.ptyId, from, to)

  /** The process check before the paste. `submit` runs a second one before Enter. */
  checkProcessBeforePaste(): Promise<void> {
    return this.guard.beforeWrite(this.signals.prePasteSignal)
  }

  /** Throws when the agent asks for permission; a promise only when its screen must catch up first. */
  checkPermission(): Promise<void> | null {
    const { prePasteSignal } = this.signals
    this.guard.assertWritable(prePasteSignal)
    const catchUp = this.afterPermissionCatchUp(this.permission.checkSafe(), () =>
      this.checkProcessBeforePaste()
    )
    return (
      catchUp?.then(() => {
        this.guard.assertWritable(prePasteSignal)
        this.permission.assertSafe()
      }) ?? null
    )
  }

  prepareWrite(pastePayload: string): Promise<ResolvedTerminalAgentPromptWrite> {
    const { promptForSchedule, inputKind } = this.options
    const { prePasteSignal } = this.signals
    return waitForAgentPromptPromise(
      prepareWindowsAntigravityPromptWrite({
        platform: this.writeHostPlatform,
        pty: this.deps.records.ptysById.get(this.target.ptyId),
        pastePayload,
        prompt: promptForSchedule,
        inputKind,
        signal: prePasteSignal
      }),
      prePasteSignal
    )
  }

  usePrepared(write: ResolvedTerminalAgentPromptWrite): void {
    this.preparedWrite = write
  }

  paste(): void {
    const { pastePayload, filePath } = this.write
    this.armRenderGate()
    this.assertInputAdmitted()
    if (!this.send(this.joinsPasteFrame ? pastePayload + AGENT_PROMPT_SUBMIT : pastePayload)) {
      throw new Error('terminal_not_writable')
    }
    this.pastedAt = Date.now()
    this.controls.promptFiles.track(this.target.ptyId, filePath)
  }

  /** The paste already carried its Enter. */
  settleJoinedSubmit(): AgentPromptSubmission {
    this.options.onSubmitWritten?.()
    this.guard.assertWritable(this.signals.deliverySignal)
    return {
      baseline: this.baselineBeforePaste ?? this.readActivity(),
      pastedAt: this.pastedAt,
      pasteWrites: 1,
      enteredAt: this.pastedAt,
      renderWait: undefined,
      withheldFor: null
    }
  }

  get submitByteLength(): number {
    return Buffer.byteLength(this.submitInput, 'utf8')
  }

  submit(): Promise<AgentPromptSubmission> {
    const { controls, options, permission, write } = this
    const { handle, ptyId } = this.target
    const { deliverySignal } = this.signals
    return deliverPastedAgentPromptSubmit({
      initialPastedAt: this.pastedAt,
      renderGate: this.renderGate,
      composerReady: options.composerReady,
      pasteIngestMs: write.pasteIngestMs,
      pasteByteLength: write.pasteByteLength,
      prompt: write.prompt,
      writeHostPlatform: this.writeHostPlatform,
      signal: deliverySignal,
      suffixFailureError: options.suffixFailureError,
      readAgent: () => this.deps.agents.getPtyAgent(ptyId),
      guardSubmit: (pastedAt) =>
        controls.submitHolds.guardSubmit(
          handle,
          ptyId,
          { ...options, promptForSchedule: write.prompt },
          {
            permissionBaseline: permission.baseline,
            pastedAt,
            signal: deliverySignal,
            beforeWrite: async () => {
              this.submitInput = await readAgentSubmitInput(this.deps, ptyId)
              await this.checkProcessBeforeEnter()
            }
          }
        ),
      assertWritable: () => this.guard.assertWritable(deliverySignal),
      readActivity: this.readActivity,
      catchUpPermissionIfLagging: (current) =>
        this.afterPermissionCatchUp(
          permission.catchUpIfLagging(current, deliverySignal, this.waitTextCache),
          () => this.checkProcessBeforeEnter()
        ),
      assertSubmitSafe: (current) => permission.assertSubmitSafe(current),
      classifyAntigravityComposer: (current, screen) =>
        controls.submitHolds.classifyAntigravityComposer(
          ptyId,
          options,
          permission.baseline,
          current,
          screen
        ),
      rearmRenderGate: () => this.armRenderGate(),
      writePaste: () => {
        this.assertInputAdmitted()
        return this.send(write.pastePayload)
      },
      writeSubmit: () => this.send(this.submitInput),
      onSubmitWritten: options.onSubmitWritten
    })
  }

  /** Presses Enter again while the agent holds the prompt unsent; answers how often. */
  resubmitWhileHeld(baseline: AgentPromptActivity, agent: TerminalAgent | null): Promise<number> {
    const { options, write } = this
    const { admissionSignal } = this.signals
    return this.controls.heldRetries.resubmitForSend(
      this.target.ptyId,
      this.target.generation,
      {
        ...options,
        signal: admissionSignal,
        beforeWrite: () => this.guard.beforeWrite(admissionSignal)
      },
      {
        baseline,
        readActivity: this.readActivity,
        isEarlierPromptTurn: this.isEarlierPromptTurn,
        assertWritable: () => {
          this.guard.assertWritable(admissionSignal)
          options.assertContinuation?.()
        },
        prompt: write.prompt,
        heldBudgetMs: getAgentPromptHeldSubmitBudgetMs(
          this.writeHostPlatform,
          agent,
          write.pastePayload
        )
      }
    )
  }

  /** After a failure, deletes a prompt file no running agent was told to read. */
  discardUnreadPromptFile(): void {
    const filePath = this.preparedWrite?.filePath
    if (filePath && (this.pastedAt === 0 || this.signals.lifecycleSignal.aborted)) {
      void this.controls.promptFiles.discardFile(filePath)
    }
  }

  disposeRenderGate(): void {
    this.renderGate?.dispose()
  }

  /** A permission catch-up is a real wait: re-run the write's own process admission after it,
   *  since the guarded Step instance may have been replaced while the screen caught up. */
  private afterPermissionCatchUp(
    catchUp: Promise<void> | null,
    checkProcess: () => Promise<void>
  ): Promise<void> | null {
    return catchUp && this.rechecksProcessAfterPermissionWait
      ? catchUp.then(() => checkProcess())
      : catchUp
  }

  private get rechecksProcessAfterPermissionWait(): boolean {
    const { beforeWrite, inputKind, workerBrief } = this.options
    return beforeWrite !== undefined && (inputKind === 'launch' || workerBrief === true)
  }

  private checkProcessBeforeEnter(): Promise<void> {
    const { suffixFailureError } = this.options
    return this.guard.beforeWrite(this.signals.deliverySignal).catch((error: unknown) => {
      throw suffixFailureError ? new Error(suffixFailureError) : error
    })
  }

  // Built from the prepared write, so it waits for the bytes the agent really gets.
  private armRenderGate(): AgentPromptRenderGate | null {
    const { agents, ptyHost, output, screens } = this.deps
    this.renderGate?.dispose()
    this.renderGate = this.options.composerReady
      ? null
      : createAgentPromptRenderGate(
          {
            getPtyAgent: (ptyId) => agents.getPtyAgent(ptyId),
            catchUpScreen: (ptyId) => screens.terminalScreens.readForWait(ptyId),
            readComposerTypedText: (ptyId) => screens.readCaughtUpComposerTypedText(ptyId),
            getTerminalSize: (ptyId) => ptyHost.getTerminalSize(ptyId),
            subscribeToTerminalData: (ptyId, listener) =>
              output.subscribeToTerminalData(ptyId, listener)
          },
          this.target.ptyId,
          this.write.pasteIngestMs,
          this.write.prompt
        )
    this.renderGate?.arm()
    return this.renderGate
  }

  private assertInputAdmitted(): void {
    assertTerminalInputAdmitted(this.deps.views, this.target.ptyId, this.options.inputSource)
  }

  private send(bytes: string): boolean {
    const { ptyHost, records } = this.deps
    const { ptyId } = this.target
    const written = Boolean(ptyHost.ptyController?.write(ptyId, bytes, this.options.inputKind))
    records.terminalRunFacts.noteProgramInput(ptyId)
    return written
  }
}
