import { OrcaRuntimeWithTitlelessPaneAgentIdentity } from '../wait/titleless-pane-agent-identity'
import { retryVibePrompt } from './vibe-held-paste'
import type { RuntimeAgentPromptWriteOptions, HeldAgentPrompt } from './agent-prompt-write-options'
import * as paste from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { agentPromptSettledWithin } from './agent-prompt-submission-verification'
import { TUI_AGENT_CONFIG } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import * as draftReader from './agent-composer-draft-reader'
import { readCursorAgentPasteDraft } from '../../../../shared/terminal/input/cursor-agent-composer-draft'

/** How often a held prompt is re-read when the agent sets no blind-retry delay. */
const HELD_PROMPT_RECHECK_MS = 1000
/** dsh's launchpad can outlast the 30 s submit budget on a slow start; keep pressing while it still holds our prompt. */
const DSH_LAUNCHPAD_SUBMIT_EXTENSION_MS = 4 * 60_000
/** Once past the normal submit budget, sample activity at 2 s cadence instead of 50 ms so main-thread tail reads stay bounded. */
const DSH_LAUNCHPAD_EXTENDED_POLL_MS = 2_000

/** Whether an OpenCode send keeps retrying past its resolution: OpenCode inserts a paste it
 *  collapses into `[Pasted ~N lines]` asynchronously, so an Enter that beats it leaves the prompt
 *  unsent (#45760). */
function armsOpenCodePasteRetry(held: HeldAgentPrompt): boolean {
  return held.prompt !== undefined && paste.openCodeCollapsesPaste(held.prompt)
}

/** Whether an OMP send keeps retrying past its resolution: a starting OMP takes a launch prompt's
 *  paste but drops the Enter written with it until it lifts its submit gate, after it already
 *  reports idle (#65585). Only launch sends arm it, since a running OMP hands back some prompts on
 *  purpose (a bare slash, `!cmd` while busy) that must not be resent. */
function armsOmpLaunchSubmitRetry(options: RuntimeAgentPromptWriteOptions): boolean {
  return options.inputKind === 'launch' && options.composerReady === true
}

/** Whether a dsh brief keeps retrying past its send: a slow start refuses Enter for longer than a
 *  worker start may wait (#60465). Only a caller that keeps its write guard until then arms it. */
function armsDshBriefRetry(options: RuntimeAgentPromptWriteOptions): boolean {
  return options.inputKind === 'orchestration' && options.onHeldPromptRetry !== undefined
}

export abstract class OrcaRuntimeWithResubmitHeldAgentPrompt extends OrcaRuntimeWithTitlelessPaneAgentIdentity {
  protected abstract assertForegroundBeforeEnter(ptyId: string): Promise<void>

  /** The extra Enters a send waits for; OpenCode's, OMP's and a dsh brief's retries run on after the send instead. */
  protected resubmitHeldAgentPromptForSend(
    ptyId: string,
    generation: number,
    options: RuntimeAgentPromptWriteOptions,
    held: HeldAgentPrompt
  ): Promise<number> {
    const agent = this.getPtyAgent(ptyId)
    if (agent === 'mistral-vibe' && this.getPtyWriteHostPlatform(ptyId) === 'win32') {
      return retryVibePrompt(held, options.signal, {
        refresh: () => this.readCurrentTerminalWaitScreen(ptyId),
        lines: () => this.terminalScreens.readCaughtUpRuled(ptyId)?.lines,
        cursor: () =>
          this.terminalScreens.wholeModel(ptyId)?.emulator.getCursorLineContext()?.rows.at(-1),
        assertGeneration: () => this.assertAgentPromptGeneration(ptyId, generation),
        foregroundProcess: async () => {
          await options.beforeWrite?.(ptyId)
          return this.ptyController?.getForegroundProcess(ptyId)
        },
        submit: () =>
          Boolean(this.ptyController?.write(ptyId, paste.AGENT_PROMPT_SUBMIT, options.inputKind))
      }).catch(() => 0)
    }
    const retriesDshBrief = agent === 'dsh' && armsDshBriefRetry(options)
    const retriesAfterSend =
      retriesDshBrief || agent === 'opencode' || agent === 'opencode2' || agent === 'omp'
    // Why: a busy Pi, OMP, OpenCode, Cursor or dsh steers or queues the send, with no new turn edge to end the wait on.
    const queuesWhileBusy = retriesAfterSend || agent === 'pi' || agent === 'cursor'
    if (queuesWhileBusy && held.baseline.status === 'working') {
      return Promise.resolve(0)
    }
    if (agent === 'cursor' && !this.mayCursorHoldPaste(ptyId, held.prompt)) {
      return Promise.resolve(0)
    }
    if (!retriesAfterSend) {
      return this.resubmitHeldAgentPrompt(ptyId, generation, agent, options, held)
    }
    if (
      retriesDshBrief ||
      (agent === 'omp' ? armsOmpLaunchSubmitRetry(options) : armsOpenCodePasteRetry(held))
    ) {
      // Why: its first recheck is a second away, so it must not delay the send's acceptance.
      const retry = this.resubmitHeldAgentPrompt(ptyId, generation, agent, options, {
        ...held,
        outlivesSend: true
      }).then(
        () => undefined,
        () => undefined
      )
      options.onHeldPromptRetry?.(retry)
    }
    return Promise.resolve(0)
  }

  /** Whether Cursor may hold `prompt` unsent: it drops only an Enter it reads along with the paste,
   *  so its chip already on screen means Enter came after. Call in Enter's event-loop turn, before
   *  the PTY can answer it. */
  private mayCursorHoldPaste(ptyId: string, prompt: string | undefined): boolean {
    if (prompt === undefined || !paste.cursorCollapsesPaste(prompt)) {
      return false
    }
    const draft = readCursorAgentPasteDraft(this.terminalScreens.readRuled(ptyId)?.lines ?? [])
    return !paste.isHeldAgentPromptDraft(draft ?? undefined, prompt, 0)
  }

  /** Arms, before a typed mailbox notice's Enter, the same held-prompt retry a send gets: at most one
   *  more Enter while the composer shows exactly the notice. Resolves true when it still waits there
   *  or the screen can't be read; null when the agent is busy, whose queued notice starts no turn to confirm it by. */
  protected armMailNoticeSubmitCheck(
    handle: string,
    ptyId: string,
    notice: string,
    isCurrent: () => boolean
  ): (() => Promise<boolean>) | null {
    let baseline: HeldAgentPrompt['baseline']
    try {
      baseline = this.getAgentPromptActivity(handle, ptyId)
    } catch {
      return null
    }
    if (baseline.status === 'working' || baseline.status === 'permission') {
      return null
    }
    const agent = this.getPtyAgent(ptyId)
    const assertMailNoticeWritable = (): void => {
      if (!isCurrent()) {
        throw new Error('terminal_handle_stale')
      }
      if (this.isPtyStopRequested(ptyId)) {
        throw new Error('terminal_not_writable')
      }
      if (this.isPtyBlockedForMailDelivery(ptyId)) {
        throw new Error('agent_prompt_blocked')
      }
    }
    const held: HeldAgentPrompt = {
      baseline,
      readActivity: () => this.getAgentPromptActivity(handle, ptyId),
      assertWritable: assertMailNoticeWritable,
      prompt: notice,
      // Why one retry interval: the notice's Enter already waited out its paste.
      heldBudgetMs:
        (agent ? TUI_AGENT_CONFIG[agent]?.submitRetryDelayMs : undefined) ?? HELD_PROMPT_RECHECK_MS
    }
    const options: RuntimeAgentPromptWriteOptions = {
      inputKind: 'orchestration',
      signal: this.getPtyLifecycleSignal(ptyId),
      beforeWrite: () => this.assertForegroundBeforeEnter(ptyId).then(assertMailNoticeWritable)
    }
    return async () => {
      const resubmits = await this.resubmitHeldAgentPrompt(
        ptyId,
        baseline.generation,
        agent,
        options,
        held
      )
      try {
        if (!isCurrent() || (await agentPromptSettledWithin(held, 0, options.signal))) {
          return false
        }
        const draft = await this.readHeldPromptDraft(ptyId, agent)
        // An unreadable screen can't show the notice was taken: report it as one that may wait.
        return (
          isCurrent() &&
          (draft === null || paste.isHeldAgentPromptDraft(draft, notice, 1 + resubmits))
        )
      } catch {
        return isCurrent()
      }
    }
  }

  /** Retry blind Enter and drafts held by Windows input-record pastes, starting dsh launchpads and
   *  chat composers or OpenCode's and Cursor's late pastes; retries cannot fail a submitted prompt. */
  private async resubmitHeldAgentPrompt(
    ptyId: string,
    generation: number,
    agent: TerminalAgent | null,
    options: RuntimeAgentPromptWriteOptions,
    held: HeldAgentPrompt
  ): Promise<number> {
    const retryDelayMs = agent ? TUI_AGENT_CONFIG[agent]?.submitRetryDelayMs : undefined
    const prompt = held.prompt
    const openCode = agent === 'opencode' || agent === 'opencode2'
    const copilot = agent === 'copilot'
    const gated = held.heldBudgetMs > 0 && prompt !== undefined
    // Why: the draft reader knows dsh's launchpad and chat composer; its first-run guide covers them once ready.
    const readsDshDraft = agent === 'dsh'
    let blind = options.composerReady === true && !readsDshDraft && retryDelayMs !== undefined
    if (!blind && !gated) {
      return 0
    }
    const recheckMs = retryDelayMs ?? HELD_PROMPT_RECHECK_MS
    const retryStartedAt = Date.now()
    // Why one recheck past the budget: the burst can end just before it, and a held prompt still needs Enter then.
    const initialDeadline = retryStartedAt + held.heldBudgetMs + recheckMs
    let deadline = initialDeadline
    // An orchestration send that waits for its retry stays inside the fixed budget so home attach timeouts do not expire mid-retry.
    const launchpadExtensionMs =
      readsDshDraft && (held.outlivesSend || options.inputKind !== 'orchestration')
        ? DSH_LAUNCHPAD_SUBMIT_EXTENSION_MS
        : 0
    // Why: a slow-starting dsh may not have painted the paste yet; only a send that waits must give up on that.
    const firstGoneReadEnds = openCode || agent === 'pi' || (readsDshDraft && !held.outlivesSend)
    const hardDeadline = Math.max(deadline, retryStartedAt + launchpadExtensionMs)
    let resubmits = 0
    let gatedResubmits = 0
    let consecutiveGoneReads = 0
    try {
      do {
        const inExtendedWait = !blind && Date.now() >= initialDeadline
        const stepMs = inExtendedWait
          ? Math.max(recheckMs, DSH_LAUNCHPAD_EXTENDED_POLL_MS)
          : recheckMs
        const waitMs = blind ? recheckMs : Math.min(stepMs, hardDeadline - Date.now())
        if (
          await agentPromptSettledWithin(
            held,
            Math.max(0, waitMs),
            options.signal,
            inExtendedWait ? DSH_LAUNCHPAD_EXTENDED_POLL_MS : undefined
          )
        ) {
          return resubmits
        }
        this.assertAgentPromptGeneration(ptyId, generation)
        // Retry only our prompt: Enter could submit user text or answer an overlay.
        const holdsPrompt = async (): Promise<boolean> =>
          prompt !== undefined &&
          paste.isHeldAgentPromptDraft(
            (await this.readHeldPromptDraft(ptyId, agent)) ?? undefined,
            prompt,
            1 + resubmits
          )
        if (!blind && !(await holdsPrompt())) {
          // Gone after a gated retry means it was taken; before one, the burst may still be read.
          // A running dsh and Pi paint their draft at once and OpenCode once a file stat resolves; gated retries
          // and Copilot require two consecutive gone reads so a single mid-repaint frame does not abort
          // the retry budget.
          if (
            firstGoneReadEnds ||
            ((gatedResubmits > 0 || copilot) && ++consecutiveGoneReads >= 2)
          ) {
            return resubmits
          }
          continue
        }
        consecutiveGoneReads = 0
        await options.beforeWrite?.(ptyId)
        // Recheck after yielding: read the screen before the synchronous deadline/turn checks to avoid stale writes.
        if (!blind) {
          if (!(await holdsPrompt())) {
            if (firstGoneReadEnds || ++consecutiveGoneReads >= 2) {
              return resubmits
            }
            continue
          }
          consecutiveGoneReads = 0
          if (Date.now() >= deadline) {
            if (launchpadExtensionMs === 0 || Date.now() >= hardDeadline) {
              return resubmits
            }
            deadline = hardDeadline
          }
        }
        if (await agentPromptSettledWithin(held, 0, options.signal)) {
          return resubmits
        }
        held.assertWritable?.()
        if (!this.ptyController?.write(ptyId, paste.AGENT_PROMPT_SUBMIT, options.inputKind)) {
          return resubmits
        }
        resubmits += 1
        if (blind) {
          blind = false
        } else {
          gatedResubmits += 1
        }
      } while (gated && Date.now() < hardDeadline)
    } catch {
      // Why: a refused retry leaves the first Enter's verdict to the verification that follows.
    }
    return resubmits
  }

  /** Fail-closed synchronous check run after preparePtyScreenBeforeEnter on deferred mail Enters. */
  protected verifyDeferredMailPointerInComposer(
    ptyId: string,
    pointer: string
  ): draftReader.DeferredPointerComposerState {
    const agent = this.getPaneTerminalAgent(ptyId) ?? this.getPtyAgent(ptyId)
    const isAntigravity = agent === 'antigravity' || this.isAntigravityMailGuardTarget(ptyId)
    if (this.providerSnapshotPreferredPtys.has(ptyId)) {
      return draftReader.verifyDeferredPointerOnProviderScreen(
        this.terminalScreens.currentProviderFrame(ptyId),
        pointer,
        agent,
        isAntigravity
      )
    }
    const state = this.terminalScreens.wholeModel(ptyId)
    if (
      !state ||
      state.unrepaintedReflowGrid !== undefined ||
      state.outputSequence < this.getPtyOutputSequence(ptyId) ||
      state.emulator.isSynchronizedOutput
    ) {
      return 'unreadable'
    }
    const context = state.emulator.getCursorLineContext()
    const draft = draftReader.readRecognizedAgentComposerDraftFromContext(
      context,
      agent,
      isAntigravity
    )
    if (draft === null) {
      // Unrecognised composers (cursor/droid/amp, or focus-out frames) keep pre-fix Enter instead
      // of releasing into a blind redrive that would double-stage over the first pointer. OMP hides
      // its caret under a selector, which an Enter would answer.
      return isAntigravity || (agent === 'omp' && context?.cursorHidden) ? 'unreadable' : 'matched'
    }
    return paste.isHeldAgentPromptDraft(draft || undefined, pointer, 0) ? 'matched' : 'missing'
  }

  /** The composer's text: undefined when empty, null when the screen could not be read. */
  private async readHeldPromptDraft(
    ptyId: string,
    agent: TerminalAgent | null
  ): Promise<string | null | undefined> {
    // Why: this read also catches the emulator up to the latest output.
    const screen = await this.readCurrentTerminalWaitScreen(ptyId)
    if (!screen) {
      return null
    }
    return draftReader.readAgentComposerDraftFromScreen(
      screen,
      this.terminalScreens.wholeModel(ptyId)?.emulator.getCursorLineContext() ?? null,
      agent,
      agent === 'antigravity' || this.isAntigravityMailGuardTarget(ptyId)
    )
  }
}
