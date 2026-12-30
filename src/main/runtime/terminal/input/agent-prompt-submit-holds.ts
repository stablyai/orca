import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import { waitForAgentPromptPromise } from './agent-prompt-signals'
import type { RuntimeTerminalPromptSubmitHold } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import type { AgentPromptActivity } from './agent-prompt-submission-verification'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { readPastedPromptSubmitHold, type PastedAgentPrompt } from './agent-prompt-submit-hold'
import {
  isAntigravityEmulatorComposerEmpty,
  isAntigravityProviderComposerEmpty
} from './agent-composer-draft-reader'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { TerminalScreens } from '../output/terminal-screens'
import type { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import { isAgentPromptPermissionBlocked } from './agent-prompt-permission-hold'

export type AgentPromptSubmitHoldsHost = {
  getActivity(handle: string, ptyId: string): AgentPromptActivity
  readWaitScreen(ptyId: string): Promise<RuntimeVisibleTerminalState | null | undefined>
  getPaneAgent(ptyId: string): TerminalAgent | null
  getPtyAgent(ptyId: string): TerminalAgent | null
  prefersProvider(ptyId: string): boolean
  getOutputSequence(ptyId: string): number
}

const SUBMIT_HOLD_SCREEN_RETRIES = 2

/** What stands between a pasted prompt and its Enter: a dialog, someone's typing or an unready composer. */
export class AgentPromptSubmitHolds {
  constructor(
    private readonly host: AgentPromptSubmitHoldsHost,
    private readonly screens: TerminalScreens,
    private readonly runFacts: TerminalRunFactsRegister
  ) {}

  /** Runs the async submit gate before Enter: a worker brief (`withholdSubmitOnDialog`) first reads
   *  what Enter would reach on the caught-up screen before `beforeWrite`, then returns `checkNow`
   *  for the caller to run synchronously after the last await, right before Enter. */
  async guardSubmit(
    handle: string,
    ptyId: string,
    options: RuntimeAgentPromptWriteOptions,
    write: {
      permissionBaseline: AgentPromptActivity
      pastedAt: number
      signal: AbortSignal
      beforeWrite: () => Promise<void>
    }
  ): Promise<{
    held: RuntimeTerminalPromptSubmitHold | null
    checkNow: ((current: AgentPromptActivity) => RuntimeTerminalPromptSubmitHold | null) | null
    screen: RuntimeVisibleTerminalState | null
  }> {
    // Why only acceptQueued: its receipt carries the withheld Enter back to a caller that reports it.
    if (!options.withholdSubmitOnDialog || !options.acceptQueued || !options.requestId) {
      await write.beforeWrite()
      return { held: null, checkNow: null, screen: null }
    }
    const pasted = {
      prompt: options.promptForSchedule,
      leadLine: options.leadLine,
      workerBrief: options.workerBrief
    }
    const { held, screen } = await waitForAgentPromptPromise(
      this.read(handle, ptyId, write.permissionBaseline, pasted),
      write.signal
    )
    if (held) {
      return { held, checkNow: null, screen }
    }
    await write.beforeWrite()
    return {
      held: null,
      screen,
      checkNow: (current) =>
        this.readNow(ptyId, write.permissionBaseline, pasted, write.pastedAt, current)
    }
  }

  /** What an Enter after the paste would answer instead of submitting it, on the caught-up screen:
   *  a dialog or a permission prompt; null when neither, or the screen can't be read in time. */
  private async read(
    handle: string,
    ptyId: string,
    permissionBaseline: AgentPromptActivity,
    pasted: PastedAgentPrompt
  ): Promise<{
    held: RuntimeTerminalPromptSubmitHold | null
    screen: RuntimeVisibleTerminalState | null
  }> {
    let screen = await this.host.readWaitScreen(ptyId)
    // Null means output arrived during the read, perhaps the dialog itself: read it again.
    for (let retry = 0; screen === null && retry < SUBMIT_HOLD_SCREEN_RETRIES; retry += 1) {
      screen = await this.host.readWaitScreen(ptyId)
    }
    const resolvedScreen = screen ?? null
    return {
      held: readPastedPromptSubmitHold(
        this.host.getPaneAgent(ptyId),
        resolvedScreen,
        pasted,
        readPermissionSignal(permissionBaseline, this.host.getActivity(handle, ptyId)),
        resolvedScreen !== null
      ),
      screen: resolvedScreen
    }
  }

  /** Classifies an Antigravity worker composer before submit: `'empty'` triggers re-paste, `'stale'` requests one fresh provider screen read (#63212). */
  classifyAntigravityComposer(
    ptyId: string,
    options: RuntimeAgentPromptWriteOptions,
    permissionBaseline: AgentPromptActivity,
    baseline: AgentPromptActivity,
    caughtUpScreen: RuntimeVisibleTerminalState | null
  ): 'empty' | 'stale' | 'ready' {
    if (
      options.composerReady ||
      !options.withholdSubmitOnDialog ||
      !options.acceptQueued ||
      !options.requestId ||
      (this.host.getPaneAgent(ptyId) ?? this.host.getPtyAgent(ptyId)) !== 'antigravity'
    ) {
      return 'ready'
    }
    const turnStarted =
      baseline.status === 'working' ||
      baseline.workingSequence > permissionBaseline.workingSequence ||
      (baseline.explicitWorkingStartedAt ?? 0) > (permissionBaseline.explicitWorkingStartedAt ?? 0)
    if (turnStarted) {
      return 'ready'
    }
    if (this.host.prefersProvider(ptyId)) {
      if (caughtUpScreen !== null && caughtUpScreen.sequence < this.host.getOutputSequence(ptyId)) {
        return 'stale'
      }
      return isAntigravityProviderComposerEmpty(caughtUpScreen) ? 'empty' : 'ready'
    }
    const state = this.screens.wholeModel(ptyId)
    return Boolean(state) &&
      state!.unrepaintedReflowGrid === undefined &&
      state!.outputSequence >= this.host.getOutputSequence(ptyId) &&
      isAntigravityEmulatorComposerEmpty(state!.emulator)
      ? 'empty'
      : 'ready'
  }

  /** The same check with no await before Enter, on the live grid, plus input someone else typed
   *  since the paste, which Enter would submit along with the brief. */
  private readNow(
    ptyId: string,
    permissionBaseline: AgentPromptActivity,
    pasted: PastedAgentPrompt,
    pastedAt: number,
    currentActivity: AgentPromptActivity
  ): RuntimeTerminalPromptSubmitHold | null {
    const typedAt = this.runFacts.readLastTypedInputAt(ptyId)
    if (typedAt !== null && typedAt >= pastedAt) {
      return 'terminal-input'
    }
    const state = this.screens.wholeModel(ptyId)
    return readPastedPromptSubmitHold(
      this.host.getPaneAgent(ptyId),
      state && projectTerminalVisibleLines(state.emulator),
      pasted,
      readPermissionSignal(permissionBaseline, currentActivity),
      this.screens.caughtUpModel(ptyId) !== null
    )
  }
}

/** `settled`: a permission signal since the baseline that the current status no longer shows. */
function readPermissionSignal(
  baseline: AgentPromptActivity,
  current: AgentPromptActivity
): 'none' | 'settled' | 'live' {
  if (!isAgentPromptPermissionBlocked(baseline, current)) {
    return 'none'
  }
  return current.status === 'permission' ? 'live' : 'settled'
}
