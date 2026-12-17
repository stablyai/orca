import { PendingHeadlessTerminal } from './headless-emulator-gate'
import { OrcaRuntimeWithCaptureProviderTerminalBuffer } from './provider-buffer-capture'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'
import {
  VISIBLE_TERMINAL_SNAPSHOT_RETRY_MS,
  VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS
} from './provider-snapshot-budget'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import type { PtyProviderBufferSnapshot } from '../../../providers/pty/provider-contract'

export abstract class ProviderVisibleState extends OrcaRuntimeWithCaptureProviderTerminalBuffer {
  protected hasUsableHeadlessProjection(ptyId: string): boolean {
    const hydration = this.headlessHydrationState.get(ptyId)
    return (
      this.headlessTerminals.has(ptyId) && hydration !== 'pending' && hydration !== 'incomplete'
    )
  }

  /** The provider's last frame while no later output or mode switch has outdated it. */
  protected readCurrentProviderVisibleState(ptyId: string): RuntimeVisibleTerminalState | null {
    const cached = this.providerVisibleStateByPtyId.get(ptyId)
    const trackedMode = this.providerModeTrackersByPtyId.get(ptyId)
    return cached?.generation === this.getPtyLifecycleGeneration(ptyId) &&
      this.getPtyOutputSequence(ptyId) <= cached.sequence &&
      (!trackedMode || trackedMode.isAlternateScreen === cached.isAlternateScreen)
      ? cached
      : null
  }

  /** Asks the provider for its current frame and caches it; null while it cannot give one now. */
  protected async captureProviderVisibleState(
    ptyId: string
  ): Promise<RuntimeVisibleTerminalState | null> {
    const generation = this.getPtyLifecycleGeneration(ptyId)
    if ((this.providerVisibleRetryAtByPtyId.get(ptyId) ?? 0) > Date.now()) {
      return null
    }

    const { snapshot, late } = await this.awaitProviderTerminalBuffer(
      ptyId,
      { scrollbackRows: 0, visibleProjection: true },
      { timeoutMs: VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS }
    )
    if (late && this.ptyLifecycleGenerationById.get(ptyId) === generation) {
      // Why: later reads must not re-await a slow capture; its frame lands in the cache instead.
      this.providerVisibleRetryAtByPtyId.set(ptyId, Number.POSITIVE_INFINITY)
      void late
        .then((landed) => {
          if (this.ptyLifecycleGenerationById.get(ptyId) !== generation) {
            return
          }
          return this.adoptProviderVisibleSnapshot(ptyId, generation, landed)
        })
        .catch(() => {})
      return null
    }
    return this.adoptProviderVisibleSnapshot(ptyId, generation, snapshot)
  }

  private async adoptProviderVisibleSnapshot(
    ptyId: string,
    generation: number,
    snapshot: PtyProviderBufferSnapshot | null
  ): Promise<RuntimeVisibleTerminalState | null> {
    if (this.ptyLifecycleGenerationById.get(ptyId) !== generation) {
      return null
    }
    if (!snapshot) {
      this.providerVisibleRetryAtByPtyId.set(ptyId, Date.now() + VISIBLE_TERMINAL_SNAPSHOT_RETRY_MS)
      return null
    }
    this.providerVisibleRetryAtByPtyId.delete(ptyId)
    if (
      this.providerSnapshotsWithLiveModeTransition.has(snapshot) &&
      this.hasUsableHeadlessProjection(ptyId)
    ) {
      // Why: the provider frame can predate a mode switch observed while its
      // RPC was pending; the ordered live emulator owns the post-switch grid.
      const liveState = await this.readHeadlessVisibleTerminalState(ptyId)
      if (liveState && liveState.isAlternateScreen === (snapshot.alternateScreen ?? false)) {
        return liveState
      }
    }
    const projection = snapshot.visibleProjection ?? (await this.parseVisibleSnapshot(snapshot))
    if (
      !projection ||
      this.ptyLifecycleGenerationById.get(ptyId) !== generation ||
      this.getPtyOutputSequence(ptyId) > snapshot.seq
    ) {
      return null
    }
    const visibleState: RuntimeVisibleTerminalState = {
      ...projection,
      isAlternateScreen: snapshot.alternateScreen ?? false,
      sequence: snapshot.seq,
      generation
    }
    this.providerVisibleStateByPtyId.set(ptyId, visibleState)
    return visibleState
  }

  protected async readHeadlessVisibleTerminalState(
    ptyId: string
  ): Promise<RuntimeVisibleTerminalState | null> {
    const model = this.headlessEmulatorGate.get(ptyId)
    if (!model) {
      return null
    }
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const state = model instanceof PendingHeadlessTerminal ? await model.ready.promise : model
    if (!state) {
      return null
    }
    await state.writeChain
    if (
      this.headlessTerminals.get(ptyId) !== state ||
      this.getPtyLifecycleGeneration(ptyId) !== generation
    ) {
      return null
    }
    return {
      ...projectTerminalVisibleLines(state.emulator),
      isAlternateScreen: state.emulator.isAlternateScreen,
      sequence: state.outputSequence,
      generation
    }
  }
}
