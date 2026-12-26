import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { providerVisibleScreenHasComposerDraft } from './agent-composer-draft-reader'
import {
  agentComposerHoldsUnsentText,
  providerScreenHoldsUnsentText
} from './agent-composer-unsent-text'
import type { TerminalScreens } from '../output/terminal-screens'
import type { TrustedTerminalScreens } from '../output/trusted-terminal-screens'
import type { AntigravityMailGuard } from '../wait/antigravity-mail-guard'

export type UnsentComposerTextHost = {
  hasModel(ptyId: string): boolean
  prefersProvider(ptyId: string): boolean
  getOutputSequence(ptyId: string): number
  getPaneAgent(ptyId: string): TerminalAgent | null
  getLastDrivingInputAt(ptyId: string): number | null
}

/** Whether an agent's composer still holds text a person typed and has not sent. */
export class UnsentComposerText {
  constructor(
    private readonly host: UnsentComposerTextHost,
    private readonly screens: TerminalScreens,
    private readonly trustedScreens: TrustedTerminalScreens,
    private readonly mailGuard: AntigravityMailGuard
  ) {}

  providerScreenHasDraft(ptyId: string, agent: TerminalAgent | null): boolean {
    if (!this.host.prefersProvider(ptyId)) {
      return false
    }
    const isAntigravity = this.mailGuard.isTarget(ptyId, agent)
    const screen = this.screens.currentProviderFrame(ptyId)
    if (agent === 'mistral-vibe' && providerScreenHoldsUnsentText(screen, agent, isAntigravity)) {
      return true
    }
    return providerVisibleScreenHasComposerDraft(
      screen,
      agent,
      isAntigravity,
      isAntigravity || this.host.getLastDrivingInputAt(ptyId) !== null
    )
  }

  /** Whether a restart would discard text the person typed; null when no current screen can tell. */
  private readNow(ptyId: string): boolean | null {
    const isAntigravity = this.mailGuard.isTarget(ptyId)
    if (this.host.prefersProvider(ptyId) || !this.host.hasModel(ptyId)) {
      return providerScreenHoldsUnsentText(
        this.screens.currentProviderFrame(ptyId),
        this.host.getPaneAgent(ptyId),
        isAntigravity
      )
    }
    const state = this.screens.wholeModel(ptyId)
    if (
      !state ||
      state.unrepaintedReflowGrid !== undefined ||
      state.outputSequence < this.host.getOutputSequence(ptyId) ||
      state.emulator.isSynchronizedOutput
    ) {
      return null
    }
    return agentComposerHoldsUnsentText(
      state.emulator.getCursorLineContext(),
      isAntigravity ? 'antigravity' : this.host.getPaneAgent(ptyId)
    )
  }

  /** Unsent text shown right now; false while the screen is behind its output. */
  isHeld(ptyId: string): boolean {
    return this.readNow(ptyId) === true
  }

  /** `readNow` once the screen has caught up with its output. */
  async read(ptyId: string): Promise<boolean | null> {
    try {
      await this.trustedScreens.catchUp(ptyId)
      // Why: after a relaunch only the provider has the screen of a terminal nothing has shown yet.
      if (!this.host.hasModel(ptyId) && this.readNow(ptyId) === null) {
        await this.screens.captureProviderFrame(ptyId)
      }
      return this.readNow(ptyId)
    } catch {
      return null
    }
  }
}
