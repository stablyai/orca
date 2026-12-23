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
import { detectTerminalWaitBlockedReason } from '../wait/terminal-wait-detection'
import { isHeadlessScreenLagging } from '../wait/blocked-tail-screen-clear'
import {
  projectedComposerDraft,
  projectTerminalVisibleLines,
  restoreProjectedComposerDraft
} from '../../../daemon/emulation/terminal-screen-projection'
import { isHeldAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import {
  isAntigravityEmulatorComposerEmpty,
  isAntigravityProviderComposerEmpty
} from './agent-composer-draft-reader'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'
import type { RuntimeTerminalWaitBlockedReason } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalPromptSubmitHold } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'

const SUBMIT_HOLD_SCREEN_RETRIES = 2

/** A dialog on a screen, read with the composer's draft put back, unless that draft is exactly the
 *  brief: its own text may read like a dialog. Any other draft may be a dialog's selected row. */
function readSubmitHoldOnScreen(
  screen: Pick<RuntimeVisibleTerminalState, 'lines' | 'draft' | 'composerDraft'>,
  briefDrafts: readonly string[]
): RuntimeTerminalWaitBlockedReason | null {
  const composerDraft = projectedComposerDraft(screen)
  const holdsBrief = briefDrafts.some((brief) => isHeldAgentPromptDraft(composerDraft, brief, 0))
  const lines = holdsBrief
    ? screen.lines
    : restoreProjectedComposerDraft(screen.lines, composerDraft)
  return detectTerminalWaitBlockedReason(lines.join('\n'))
}

/** Checks a prompt write runs before it types or submits. */
export abstract class OrcaRuntimeWithAgentPromptWriteGuards extends OrcaRuntimeWithResubmitHeldAgentPrompt {
  protected createAgentPromptWritabilityGuard(
    handle: string,
    ptyId: string,
    generation: number,
    incarnationId: string | null | undefined,
    options: Pick<RuntimeAgentPromptWriteOptions, 'expectedBinding' | 'beforeWrite'>
  ): {
    assertWritable: (signal: AbortSignal) => void
    beforeWrite: (signal: AbortSignal) => Promise<void>
  } {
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

  /** Runs the async submit gate before Enter: a worker brief (`withholdSubmitOnDialog`) first reads
   *  what Enter would reach on the caught-up screen before `beforeWrite`, then returns `checkNow`
   *  for the caller to run synchronously after the last await, right before Enter. */
  protected async guardAgentPromptSubmit(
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
    const prompt = options.promptForSchedule
    // The composer may show the typed lead line ahead of the pasted brief.
    const briefDrafts =
      prompt === undefined
        ? []
        : options.leadLine
          ? [prompt, `${options.leadLine} ${prompt}`]
          : [prompt]
    const { held, screen } = await waitForAgentPromptPromise(
      this.readAgentPromptSubmitHold(handle, ptyId, write.permissionBaseline, briefDrafts),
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
        this.readAgentPromptSubmitHoldNow(
          handle,
          ptyId,
          write.permissionBaseline,
          briefDrafts,
          write.pastedAt,
          current
        )
    }
  }

  /** What an Enter after the paste would answer instead of submitting it, on the caught-up screen:
   *  a dialog or a permission prompt; null when neither, or the screen can't be read in time. */
  protected async readAgentPromptSubmitHold(
    handle: string,
    ptyId: string,
    permissionBaseline: AgentPromptActivity,
    briefDrafts: readonly string[]
  ): Promise<{
    held: RuntimeTerminalPromptSubmitHold | null
    screen: RuntimeVisibleTerminalState | null
  }> {
    let screen = await this.readCurrentTerminalWaitScreen(ptyId)
    // Null means output arrived during the read, perhaps the dialog itself: read it again.
    for (let retry = 0; screen === null && retry < SUBMIT_HOLD_SCREEN_RETRIES; retry += 1) {
      screen = await this.readCurrentTerminalWaitScreen(ptyId)
    }
    const resolvedScreen = screen ?? null
    return {
      held:
        (resolvedScreen ? readSubmitHoldOnScreen(resolvedScreen, briefDrafts) : null) ??
        this.readAgentPromptPermissionHold(handle, ptyId, permissionBaseline),
      screen: resolvedScreen
    }
  }

  /** Classifies an Antigravity worker composer before submit: `'empty'` triggers re-paste, `'stale'` requests one fresh provider screen read (#63212). */
  protected classifyAntigravityComposerBeforeSubmit(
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
      (this.getPaneTerminalAgent(ptyId) ?? this.getPtyAgent(ptyId)) !== 'antigravity'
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
    if (this.providerSnapshotPreferredPtys.has(ptyId)) {
      if (caughtUpScreen !== null && caughtUpScreen.sequence < this.getPtyOutputSequence(ptyId)) {
        return 'stale'
      }
      return isAntigravityProviderComposerEmpty(caughtUpScreen) ? 'empty' : 'ready'
    }
    const state = this.readWholeScreenModel(ptyId)
    return Boolean(state) &&
      state!.unrepaintedReflowGrid === undefined &&
      state!.outputSequence >= this.getPtyOutputSequence(ptyId) &&
      isAntigravityEmulatorComposerEmpty(state!.emulator)
      ? 'empty'
      : 'ready'
  }

  /** The same check with no await before Enter, on the live grid, plus input someone else typed
   *  since the paste, which Enter would submit along with the brief. */
  protected readAgentPromptSubmitHoldNow(
    handle: string,
    ptyId: string,
    permissionBaseline: AgentPromptActivity,
    briefDrafts: readonly string[],
    pastedAt: number,
    currentActivity?: AgentPromptActivity
  ): RuntimeTerminalPromptSubmitHold | null {
    const typedAt = this.terminalRunFacts.readLastTypedInputAt(ptyId)
    if (typedAt !== null && typedAt >= pastedAt) {
      return 'terminal-input'
    }
    const state = this.readWholeScreenModel(ptyId)
    return (
      (state
        ? readSubmitHoldOnScreen(projectTerminalVisibleLines(state.emulator), briefDrafts)
        : null) ??
      this.readAgentPromptPermissionHold(handle, ptyId, permissionBaseline, currentActivity)
    )
  }

  private readAgentPromptPermissionHold(
    handle: string,
    ptyId: string,
    permissionBaseline: AgentPromptActivity,
    currentActivity = this.getAgentPromptActivity(handle, ptyId)
  ): RuntimeTerminalPromptSubmitHold | null {
    return this.isAgentPromptPermissionBlocked(permissionBaseline, currentActivity)
      ? 'agent-approval-prompt'
      : null
  }
}
