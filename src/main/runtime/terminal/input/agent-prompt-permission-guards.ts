import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'
import {
  AgentPromptPermissionReturnedError,
  isAgentPromptPermissionBlocked,
  assertAgentPromptPermissionSafe
} from './agent-prompt-permission-hold'
import { waitForAgentPromptPromise } from './agent-prompt-signals'
import type {
  AgentPromptActivity,
  AgentPromptWaitTextCache
} from './agent-prompt-submission-verification'
import { isHeadlessScreenLagging } from '../wait/blocked-tail-screen-clear'
import {
  agentComposerProvablyOccupied,
  composerOccupiedRefusal,
  inputCoveredRefusal
} from './occupied-agent-composer'
import type {
  RuntimeVisibleTerminalState,
  RuntimeHeadlessTerminal
} from '../records/runtime-terminal-state-records'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { TerminalScreens } from '../output/terminal-screens'
import type { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import type { HeldPromptDrafts } from './held-prompt-drafts'

type AgentPromptPermissionGuardsHost = {
  catchUpRestoringScreen(ptyId: string): Promise<void> | null
  getActivity(
    handle: string,
    ptyId: string,
    waitTextCache?: AgentPromptWaitTextCache
  ): AgentPromptActivity
  getModel(ptyId: string): RuntimeHeadlessTerminal | undefined
  getOutputSequence(ptyId: string): number
  readWaitScreen(ptyId: string): Promise<RuntimeVisibleTerminalState | null | undefined>
  getRecipientAgent(ptyId: string): TerminalAgent | null
  /** Whether Pi's input box holds text, as Orca's Pi extension last reported it. */
  readReportedDraft(ptyId: string, agent: TerminalAgent | null): boolean | undefined
  /** Whether a person writes in an editor the agent opened, which the prompt would be typed into. */
  readEditorOpen(ptyId: string): Promise<boolean>
  /** Whether a person opened a menu or another view there, which would take the prompt and its Enter. */
  readInputCovered(ptyId: string): Promise<boolean>
  /** A mail notice is being typed into this pane now. */
  hasMailFlight(ptyId: string): boolean
}

/** Keeps a prompt out of a terminal whose agent asks for permission or holds someone's draft. */
export class AgentPromptPermissionGuards {
  constructor(
    private readonly host: AgentPromptPermissionGuardsHost,
    private readonly screens: TerminalScreens,
    private readonly runFacts: TerminalRunFactsRegister,
    private readonly drafts: HeldPromptDrafts
  ) {}

  /** Wait for a lagging headless screen before refusing a prompt on stale tail text (#55072). */
  async create(
    handle: string,
    ptyId: string,
    admissionSignal: AbortSignal,
    options: Pick<RuntimeAgentPromptWriteOptions, 'onPermission' | 'refuseComposerDraft'>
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
      isHeadlessScreenLagging(this.host.getModel(ptyId), this.host.getOutputSequence(ptyId))
    const catchUp = async (
      signal: AbortSignal,
      waitTextCache?: AgentPromptWaitTextCache
    ): Promise<void> => {
      await waitForAgentPromptPromise(this.host.readWaitScreen(ptyId), signal)
      if (waitTextCache) {
        waitTextCache.waitText = undefined
      }
    }
    const restoring = options.refuseComposerDraft && this.host.catchUpRestoringScreen(ptyId)
    if (restoring) {
      await waitForAgentPromptPromise(restoring, admissionSignal)
    }
    if (
      options.refuseComposerDraft &&
      (await waitForAgentPromptPromise(this.host.readEditorOpen(ptyId), admissionSignal))
    ) {
      throw inputCoveredRefusal(handle)
    }
    let baseline = this.host.getActivity(handle, ptyId)
    if (needsCatchUp(null, baseline)) {
      await catchUp(admissionSignal)
      baseline = this.host.getActivity(handle, ptyId)
    }
    const assertSafe = (current = this.host.getActivity(handle, ptyId)): void => {
      if (options.onPermission === 'wait') {
        this.throwIfReturned(baseline, current)
      }
      assertAgentPromptPermissionSafe(baseline, current)
      if (
        options.refuseComposerDraft &&
        (options.refuseComposerDraft !== 'person-typed' || this.runFacts.isPersonTyping(ptyId)) &&
        this.holdsUnsentDraft(ptyId)
      ) {
        throw composerOccupiedRefusal(handle)
      }
    }
    assertSafe(baseline)
    // A CLI send may be meant for the menu itself.
    if (
      options.refuseComposerDraft === true &&
      (await waitForAgentPromptPromise(this.host.readInputCovered(ptyId), admissionSignal))
    ) {
      throw inputCoveredRefusal(handle)
    }
    return {
      baseline,
      checkSafe: () => {
        const current = this.host.getActivity(handle, ptyId)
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
        assertAgentPromptPermissionSafe(baseline, current)
      }
    }
  }

  /** Whether a prompt written now would be refused with `agent_prompt_blocked`. */
  refusesOnPermission(handle: string, ptyId: string): boolean {
    return this.host.getActivity(handle, ptyId).status === 'permission'
  }

  holdsUnsentDraft(ptyId: string): boolean {
    const agent = this.host.getRecipientAgent(ptyId)
    return (
      !this.holdsOwnMailNotice(ptyId) &&
      agentComposerProvablyOccupied(
        this.screens.wholeModel(ptyId),
        this.host.getOutputSequence(ptyId),
        agent,
        this.host.readReportedDraft(ptyId, agent)
      )
    )
  }

  /** Under `wait`, a pre-paste refusal is the hold's to resume rather than the caller's to see. */
  private throwIfReturned(baseline: AgentPromptActivity, current: AgentPromptActivity): void {
    if (isAgentPromptPermissionBlocked(baseline, current)) {
      throw new AgentPromptPermissionReturnedError()
    }
  }

  /** Orca's own notice, waiting for its Enter or left behind without one: the sender can't clear it. */
  private holdsOwnMailNotice(ptyId: string): boolean {
    if (this.host.hasMailFlight(ptyId)) {
      return true
    }
    const notice = this.runFacts.readTypedMailNotice(ptyId)
    return notice !== null && this.drafts.verifyDeferredMailPointer(ptyId, notice) === 'matched'
  }
}
