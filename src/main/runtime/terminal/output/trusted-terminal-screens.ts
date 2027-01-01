import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import { TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS } from '../wait/terminal-interactive-probe-budget'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { RuntimeTerminalRowMetadata } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalScreens } from './terminal-screens'

export type TrustedTerminalScreen = {
  lines: readonly string[]
  draft?: string
  composerDraft?: string
  tailRows?: readonly RuntimeTerminalRowMetadata[]
}

type TrustedTerminalScreensHost = {
  getModel(ptyId: string): RuntimeHeadlessTerminal | undefined
  /** Main's model holds only part of this terminal, so only the provider's frame counts. */
  prefersProvider(ptyId: string): boolean
  pendingAttach(ptyId: string): Promise<boolean> | undefined
  isHydrating(ptyId: string): boolean
  getOutputSequence(ptyId: string): number
  getLifecycleGeneration(ptyId: string): number
  isMailGuardTarget(ptyId: string): boolean
}

/** The screens a sensitive keystroke may be judged on: whole, current and never guessed. */
export class TrustedTerminalScreens {
  private readonly captureInFlight = new Set<string>()

  constructor(
    private readonly host: TrustedTerminalScreensHost,
    private readonly screens: TerminalScreens
  ) {}

  /** The caught-up whole screen available without provider I/O; null when partial, lagging, or uncached.
   *  A provider-preferred grid may hold only the bytes since reattach, so there only the provider's frame counts. */
  read(ptyId: string): TrustedTerminalScreen | null {
    return this.host.prefersProvider(ptyId)
      ? this.screens.currentProviderFrame(ptyId)
      : this.screens.readCaughtUpRuled(ptyId)
  }

  /** Bounded async catch-up of the trusted screen before sending a sensitive keystroke like Enter.
   *  Never uses readVisible's primary-screen empty fallback on provider-preferred PTYs. */
  async catchUp(ptyId: string): Promise<void> {
    const pending = !this.host.getModel(ptyId) && this.host.pendingAttach(ptyId)
    let budget = TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS
    if (pending) {
      const start = performance.now()
      await withTimeout(pending, budget, false)
      budget -= performance.now() - start
      if (budget <= 0) {
        return
      }
    }
    if (!this.host.prefersProvider(ptyId)) {
      const state = this.host.getModel(ptyId)
      if (
        state &&
        (state.outputSequence < this.host.getOutputSequence(ptyId) || this.host.isHydrating(ptyId))
      ) {
        const generation = this.host.getLifecycleGeneration(ptyId)
        await withTimeout(
          state.writeChain.then(
            () =>
              state.emulator.hasWriteGap &&
              this.host.getLifecycleGeneration(ptyId) === generation &&
              this.host.getModel(ptyId) === state &&
              !this.screens.currentProviderFrame(ptyId)
                ? this.screens.captureProviderFrame(ptyId)
                : null,
            () => null
          ),
          budget,
          null
        )
      }
      return
    }
    if (!this.screens.currentProviderFrame(ptyId)) {
      await withTimeout(this.screens.captureProviderFrame(ptyId), budget, null)
    }
  }

  /** Coalesced, non-blocking provider frame capture when waiting delivery is held on a reattached pane. */
  requestForDelivery(ptyId: string, onLanded: () => void): void {
    if (
      !this.host.isMailGuardTarget(ptyId) ||
      !this.host.prefersProvider(ptyId) ||
      this.screens.currentProviderFrame(ptyId) ||
      this.captureInFlight.has(ptyId)
    ) {
      return
    }
    const generation = this.host.getLifecycleGeneration(ptyId)
    this.captureInFlight.add(ptyId)
    void this.screens
      .captureProviderFrame(ptyId)
      .then((frame) => {
        if (frame && this.host.getLifecycleGeneration(ptyId) === generation) {
          onLanded()
        }
      })
      .catch(() => undefined)
      .finally(() => {
        this.captureInFlight.delete(ptyId)
      })
  }
}
