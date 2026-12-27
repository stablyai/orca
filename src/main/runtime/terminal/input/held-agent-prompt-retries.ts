import { retryVibePrompt } from './vibe-held-paste'
import type { TerminalScreens } from '../output/terminal-screens'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import {
  AGENT_PROMPT_SUBMIT,
  isHeldAgentPromptDraft,
  openCodeCollapsesPaste
} from '#shared/agent-launch/startup/agent-prompt-injection'
import type { AgentPromptActivity } from './agent-prompt-submission-verification'
import { agentPromptSettledWithin } from './agent-prompt-submission-verification'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { AgentPromptWritability } from './agent-prompt-writability'
import type { HeldPromptDrafts } from './held-prompt-drafts'
import type { TuiAgentConfig } from '#shared/agent-launch/catalog/tui-agent-config-types'

/** How often a held prompt is re-read when the agent sets no blind-retry delay. */
const HELD_PROMPT_RECHECK_MS = 1000
/** dsh's launchpad can outlast the 30 s submit budget on a slow start; keep pressing while it still holds our prompt. */
const DSH_LAUNCHPAD_SUBMIT_EXTENSION_MS = 4 * 60_000
/** Once past the normal submit budget, sample activity at 2 s cadence instead of 50 ms so main-thread tail reads stay bounded. */
const DSH_LAUNCHPAD_EXTENDED_POLL_MS = 2_000

type HeldAgentPrompt = {
  baseline: AgentPromptActivity
  readActivity: () => AgentPromptActivity
  isEarlierPromptTurn: (baseline: AgentPromptActivity, current: AgentPromptActivity) => boolean
  /** Synchronous writability recheck run after the last await, immediately before retry Enter. */
  assertWritable?: () => void
  prompt: string | undefined
  inputStillCurrent?: () => boolean
  heldBudgetMs: number
  /** The retry runs on after its send, so it holds no receipt up. */
  outlivesSend?: true
}

function submitRetryDelayMsOf(agent: TerminalAgent | null): number | undefined {
  const configs: Partial<Record<TerminalAgent, TuiAgentConfig>> = TUI_AGENT_CONFIG
  return agent ? configs[agent]?.submitRetryDelayMs : undefined
}

/** Whether an OpenCode send keeps retrying past its resolution: OpenCode inserts a paste it
 *  collapses into `[Pasted ~N lines]` asynchronously, so an Enter that beats it leaves the prompt
 *  unsent (#45760). */
function armsOpenCodePasteRetry(held: HeldAgentPrompt): boolean {
  return held.prompt !== undefined && openCodeCollapsesPaste(held.prompt)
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

export type HeldAgentPromptRetriesHost = {
  getPtyAgent(ptyId: string): TerminalAgent | null
  getActivity(handle: string, ptyId: string): AgentPromptActivity
  isEarlierPromptTurn(
    ptyId: string,
    baseline: AgentPromptActivity,
    current: AgentPromptActivity
  ): boolean
  isStopRequested(ptyId: string): boolean
  blocksMail(ptyId: string): boolean
  /** Aborts when the PTY's process ends or is replaced. */
  getLifecycleSignal(ptyId: string): AbortSignal
  assertForegroundBeforeEnter(ptyId: string): Promise<void>
  screens: TerminalScreens
  readSubmitInput(ptyId: string): Promise<string>
  getController(): RuntimePtyController | null
}

/** Presses Enter again for a prompt an agent took in but left unsent in its composer. */
export class HeldAgentPromptRetries {
  constructor(
    private readonly host: HeldAgentPromptRetriesHost,
    private readonly writability: AgentPromptWritability,
    private readonly drafts: HeldPromptDrafts
  ) {}

  /** The extra Enters a send waits for; OpenCode's, OMP's and a dsh brief's retries run on after the send instead. */
  resubmitForSend(
    ptyId: string,
    generation: number,
    options: RuntimeAgentPromptWriteOptions,
    held: HeldAgentPrompt
  ): Promise<number> {
    const agent = this.host.getPtyAgent(ptyId)
    if (agent === 'mistral-vibe') {
      return retryVibePrompt(held, options.signal, {
        refresh: () => this.host.screens.readForWait(ptyId),
        lines: () => this.host.screens.readCaughtUpRuled(ptyId)?.lines,
        cursor: () =>
          this.host.screens.wholeModel(ptyId)?.emulator.getCursorLineContext()?.rows.at(-1),
        assertGeneration: () => this.writability.assertGeneration(ptyId, generation),
        foregroundProcess: async () => {
          await options.beforeWrite?.(ptyId)
          return this.host.getController()?.getForegroundProcess(ptyId)
        },
        submit: () =>
          Boolean(this.host.getController()?.write(ptyId, AGENT_PROMPT_SUBMIT, options.inputKind))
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
    if (agent === 'cursor' && !this.drafts.mayCursorHoldPaste(ptyId, held.prompt)) {
      return Promise.resolve(0)
    }
    if (!retriesAfterSend) {
      return this.resubmit(ptyId, generation, agent, options, held)
    }
    if (
      retriesDshBrief ||
      (agent === 'omp' ? armsOmpLaunchSubmitRetry(options) : armsOpenCodePasteRetry(held))
    ) {
      // Why: its first recheck is a second away, so it must not delay the send's acceptance.
      const retry = this.resubmit(ptyId, generation, agent, options, {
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

  /** Arms, before a typed mailbox notice's Enter, the same held-prompt retry a send gets: at most one
   *  more Enter while the composer shows exactly the notice. Resolves true when it still waits there
   *  or the screen can't be read; null when the agent is busy, whose queued notice starts no turn to confirm it by. */
  armMailNoticeSubmitCheck(
    handle: string,
    ptyId: string,
    notice: string,
    isCurrent: () => boolean
  ): (() => Promise<boolean>) | null {
    let baseline: AgentPromptActivity
    try {
      baseline = this.host.getActivity(handle, ptyId)
    } catch {
      return null
    }
    if (baseline.status === 'working' || baseline.status === 'permission') {
      return null
    }
    const agent = this.host.getPtyAgent(ptyId)
    const assertMailNoticeWritable = (): void => {
      if (!isCurrent()) {
        throw new Error('terminal_handle_stale')
      }
      if (this.host.isStopRequested(ptyId)) {
        throw new Error('terminal_not_writable')
      }
      if (this.host.blocksMail(ptyId)) {
        throw new Error('agent_prompt_blocked')
      }
    }
    const held: HeldAgentPrompt = {
      baseline,
      readActivity: () => this.host.getActivity(handle, ptyId),
      isEarlierPromptTurn: (...activities) => this.host.isEarlierPromptTurn(ptyId, ...activities),
      assertWritable: assertMailNoticeWritable,
      prompt: notice,
      // Why one retry interval: the notice's Enter already waited out its paste.
      heldBudgetMs: submitRetryDelayMsOf(agent) ?? HELD_PROMPT_RECHECK_MS
    }
    const options: RuntimeAgentPromptWriteOptions = {
      inputKind: 'orchestration',
      signal: this.host.getLifecycleSignal(ptyId),
      beforeWrite: () => this.host.assertForegroundBeforeEnter(ptyId).then(assertMailNoticeWritable)
    }
    return async () => {
      const resubmits = await this.resubmit(ptyId, baseline.generation, agent, options, held)
      try {
        if (!isCurrent() || (await agentPromptSettledWithin(held, 0, options.signal))) {
          return false
        }
        const draft = await this.drafts.read(ptyId, agent)
        // An unreadable screen can't show the notice was taken: report it as one that may wait.
        return (
          isCurrent() &&
          (draft === null || isHeldAgentPromptDraft(draft, notice, 1 + resubmits, agent))
        )
      } catch {
        return isCurrent()
      }
    }
  }

  /** Retry blind Enter and drafts held by Windows input-record pastes, starting dsh launchpads and
   *  chat composers or OpenCode's and Cursor's late pastes; retries cannot fail a submitted prompt. */
  private async resubmit(
    ptyId: string,
    generation: number,
    agent: TerminalAgent | null,
    options: RuntimeAgentPromptWriteOptions,
    held: HeldAgentPrompt
  ): Promise<number> {
    const retryDelayMs = submitRetryDelayMsOf(agent)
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
        this.writability.assertGeneration(ptyId, generation)
        // Retry only our prompt: Enter could submit user text or answer an overlay.
        const holdsPrompt = async (): Promise<boolean> =>
          prompt !== undefined &&
          isHeldAgentPromptDraft(
            (await this.drafts.read(ptyId, agent)) ?? undefined,
            prompt,
            1 + resubmits,
            agent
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
        const submitInput = await this.host.readSubmitInput(ptyId)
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
        if (!this.host.getController()?.write(ptyId, submitInput, options.inputKind)) {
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
}
