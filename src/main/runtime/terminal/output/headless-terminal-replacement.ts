import type { ProviderTerminalBuffers } from './provider-terminal-buffers'
import type { TerminalCwdTracker } from './terminal-cwd-tracker'
import type { HeadlessTerminalRetention } from './headless-terminal-retention'
import type { HeadlessTerminalModels } from './headless-terminal-models'

/** Rebuilds a terminal's headless model after its PTY proves to run on another host or shell. */
export class HeadlessTerminalReplacement {
  constructor(
    private readonly models: HeadlessTerminalModels,
    private readonly retention: HeadlessTerminalRetention,
    private readonly providerSnapshotPreferredPtys: Set<string>,
    private readonly providerBuffers: ProviderTerminalBuffers,
    private readonly terminalCwds: TerminalCwdTracker,
    private readonly getLifecycleGeneration: (ptyId: string) => number,
    /** A rebuild changed the model, which no output announces to its readers. */
    private readonly screenSeeded: (ptyId: string) => void
  ) {}

  /** The old model ran under the wrong path rules; rebuild it from the provider's own snapshot. */
  replace(ptyId: string, retryLateSeed = true): void {
    this.retention.dispose(ptyId)
    this.providerSnapshotPreferredPtys.add(ptyId)
    const dims = this.models.sizeOf(ptyId)
    const state = this.models.create(ptyId, dims)
    this.models.live.set(ptyId, state)
    const generation = this.getLifecycleGeneration(ptyId)
    let trustLiveModel = false
    state.writeChain = state.writeChain
      .then(async () => {
        if (this.models.live.get(ptyId) !== state) {
          return
        }
        const { snapshot, late } = await this.providerBuffers.await(ptyId)
        if (this.models.live.get(ptyId) !== state) {
          return
        }
        if (!snapshot) {
          trustLiveModel = retryLateSeed && late === null
          void late?.then((landed) => {
            if (
              this.models.live.get(ptyId) !== state ||
              this.getLifecycleGeneration(ptyId) !== generation
            ) {
              return
            }
            if (!retryLateSeed) {
              return
            }
            if (!landed) {
              // The provider gave nothing, so trust the live model.
              this.providerSnapshotPreferredPtys.delete(ptyId)
              this.screenSeeded(ptyId)
            } else {
              // Live bytes moved this model on, so the late image is stale; capture once more.
              this.replace(ptyId, false)
            }
          })
          return
        }
        const data = `${snapshot.scrollbackAnsi ?? ''}${snapshot.data}`
        // Why: a newer live OSC 7 can arrive while the snapshot is in flight;
        // only seed metadata while no post-correction CWD has won the race.
        if (this.terminalCwds.cwdOf(ptyId) === undefined) {
          this.terminalCwds.recordOutput(ptyId, data)
        }
        await state.emulator.write(data)
        if (this.models.live.get(ptyId) !== state) {
          return
        }
        if (snapshot.cwd !== undefined) {
          state.emulator.setCwd(snapshot.cwd)
          this.terminalCwds.seedCwd(ptyId, snapshot.cwd)
        }
        if (snapshot.oscLinks !== undefined) {
          state.emulator.setRestoredOscLinks(snapshot.oscLinks)
        }
        state.ownership.seedOwner(snapshot.terminalOwner, {
          alternateScreen: state.emulator.isAlternateScreen
        })
        state.outputSequence = snapshot.seq
        trustLiveModel = true
      })
      .catch(() => {
        // Best-effort: live bytes already chain behind this replacement state.
      })
      .finally(() => {
        if (this.models.live.get(ptyId) === state) {
          // A failed seed leaves a partial model even when the provider answered on time.
          if (trustLiveModel) {
            this.providerSnapshotPreferredPtys.delete(ptyId)
          }
          this.screenSeeded(ptyId)
        }
      })
  }
}
