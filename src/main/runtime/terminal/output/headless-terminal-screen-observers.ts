import type { TerminalCursorContext } from '../../../../shared/terminal/input/terminal-composer-draft'
import { notifyRuntimeListeners } from '../../events/runtime-listener-delivery'
import { addListenerToMap } from '../layout/terminal-listener-map'
import { OrcaRuntimeWithVisibleSnapshotPreview } from './terminal-visible-state'

/** What a reader of a pane's own screen model needs: hearing a restore settle it, waiting for it to
 *  apply what is queued, and its cursor rows as the TUI painted them. */
export abstract class OrcaRuntimeWithHeadlessTerminalScreenObservers extends OrcaRuntimeWithVisibleSnapshotPreview {
  private readonly screenSeedListeners = new Map<string, Set<() => void>>()

  /** Hears each restore of this PTY's screen model settle, seeded or not, which no output announces. */
  subscribeToScreenSeeded(ptyId: string, listener: () => void): () => void {
    return addListenerToMap(this.screenSeedListeners, ptyId, listener)
  }

  /** Once the model has applied what is queued now: the seed and any live output held behind it. */
  protected override notifyScreenSeeded(ptyId: string): void {
    void this.headlessTerminals.get(ptyId)?.writeChain.then(() => {
      const listeners = this.screenSeedListeners.get(ptyId) ?? []
      notifyRuntimeListeners(listeners, (listener) => listener(), 'screen-seeded')
    })
  }

  /** Settles once this PTY's screen model has applied what is queued for it now. */
  async whenScreenModelApplied(ptyId: string): Promise<void> {
    await this.headlessTerminals.get(ptyId)?.writeChain
  }

  /** The cursor rows as the TUI painted them, once the whole screen model has applied every PTY
   *  chunk; null while it lags, without a whole model, or on a grid reflowed off the painted one. */
  readCaughtUpCursorLineContext(ptyId: string): TerminalCursorContext | null {
    const state = this.readWholeScreenModel(ptyId)
    return state &&
      state.unrepaintedReflowGrid === undefined &&
      state.outputSequence === this.getPtyOutputSequence(ptyId)
      ? state.emulator.getCursorLineContext()
      : null
  }
}
