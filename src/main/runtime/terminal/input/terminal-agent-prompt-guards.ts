import type { AgentPromptActivity } from './agent-prompt-submission-verification'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import { waitForAgentPromptPromise } from './agent-prompt-signals'
import { OrcaRuntimeWithAgentPromptAdmission } from './terminal-agent-prompt-admission'
import { detectTerminalWaitBlockedReason } from '../wait/terminal-wait-detection'
import {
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
  screen: { lines: string[]; draft?: string },
  briefDrafts: readonly string[]
): RuntimeTerminalWaitBlockedReason | null {
  const holdsBrief = briefDrafts.some((brief) => isHeldAgentPromptDraft(screen.draft, brief, 0))
  const lines = holdsBrief
    ? screen.lines
    : restoreProjectedComposerDraft(screen.lines, screen.draft)
  return detectTerminalWaitBlockedReason(lines.join('\n'))
}

/** Checks a prompt write runs before it types or submits. */
export abstract class OrcaRuntimeWithAgentPromptWriteGuards extends OrcaRuntimeWithAgentPromptAdmission {
  protected createAgentFrameGuard(
    handle: string,
    ptyId: string,
    options: RuntimeAgentPromptWriteOptions,
    permissionBaseline: AgentPromptActivity
  ) {
    const prompt = options.promptForSchedule
    const briefDrafts =
      prompt === undefined
        ? []
        : options.leadLine
          ? [prompt, `${options.leadLine} ${prompt}`]
          : [prompt]
    let revision = this.terminalRunFacts.readTypedInputRevision(ptyId)
    const checkNow = (current: AgentPromptActivity) =>
      this.readAgentPromptSubmitHoldNow(
        handle,
        ptyId,
        permissionBaseline,
        briefDrafts,
        revision,
        current
      )
    return {
      checkNow,
      write: (data: string, canDispatch: () => boolean) => {
        const check = options.revalidateAfterWait ?? options.beforeWrite
        const afterWait =
          check &&
          (async () => {
            await check(ptyId)
            return true
          })
        let admitted = false
        const dispatch = () => {
          admitted = canDispatch()
          return admitted
        }
        const result =
          this.ptyController?.write(ptyId, data, options.inputKind, dispatch, afterWait) ?? false
        const accepted = (ok: boolean) => {
          // Count only our own frame, even if other input ran before the queue promise settled.
          if (
            ok &&
            admitted &&
            options.inputKind === 'driving' &&
            this.terminalRunFacts.readTypedInputRevision(ptyId) > revision
          ) {
            revision++
          }
          return ok
        }
        return typeof result === 'boolean' ? accepted(result) : result.then(accepted)
      },
      guardSubmit: async (signal: AbortSignal, beforeWrite: () => Promise<void>) => {
        if (!options.withholdSubmitOnDialog || !options.acceptQueued || !options.requestId) {
          await beforeWrite()
          return {
            held: null,
            screen: null,
            checkNow: (current: AgentPromptActivity) => {
              if (checkNow(current)) {
                throw new Error('agent_prompt_blocked')
              }
              return null
            }
          }
        }
        const { held, screen } = await waitForAgentPromptPromise(
          this.readAgentPromptSubmitHold(handle, ptyId, permissionBaseline, briefDrafts),
          signal
        )
        if (held) {
          return { held, checkNow: null, screen }
        }
        await beforeWrite()
        return { held: null, screen, checkNow }
      }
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
    revision: number,
    currentActivity?: AgentPromptActivity
  ): RuntimeTerminalPromptSubmitHold | null {
    if (this.terminalRunFacts.readTypedInputRevision(ptyId) !== revision) {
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
