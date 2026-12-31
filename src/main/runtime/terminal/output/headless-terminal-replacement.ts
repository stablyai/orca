import { withoutExecutedControls } from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import type { ProviderTerminalBuffers } from './provider-terminal-buffers'
import type { TerminalCwdTracker } from './terminal-cwd-tracker'
import type { HeadlessTerminalRetention } from './headless-terminal-retention'
import type { HeadlessTerminalModels } from './headless-terminal-models'

type RebuildOptions = {
  /** Main knows that its own copy lacks output, so without a snapshot the provider's stays the one to read. */
  missedOutput?: boolean
  /** The PTY's grid where the caller knows it before main does. */
  size?: { cols: number; rows: number }
  retry?: boolean
}

/** Rebuilds a terminal's headless model from the provider's own snapshot: its PTY proved to run on
 *  another host or shell, or main missed the start of its screen. */
export class HeadlessTerminalReplacement {
  constructor(
    private readonly models: HeadlessTerminalModels,
    private readonly retention: HeadlessTerminalRetention,
    private readonly providerSnapshotPreferredPtys: Set<string>,
    private readonly hydration: Map<string, 'pending' | 'done'>,
    private readonly providerBuffers: ProviderTerminalBuffers,
    private readonly terminalCwds: TerminalCwdTracker,
    private readonly getLifecycleGeneration: (ptyId: string) => number,
    private readonly getOutputSequence: (ptyId: string) => number
  ) {}

  replace(ptyId: string, { missedOutput = false, size, retry = true }: RebuildOptions = {}): void {
    const disposedThrough = this.getOutputSequence(ptyId)
    this.retention.dispose(ptyId)
    this.providerSnapshotPreferredPtys.add(ptyId)
    this.hydration.set(ptyId, 'pending')
    const state = this.models.create(ptyId, size ?? this.models.sizeOf(ptyId))
    this.models.live.set(ptyId, state)
    const generation = this.getLifecycleGeneration(ptyId)
    let trustLiveModel = false
    state.writeChain = state.writeChain
      .then(async () => {
        if (this.models.live.get(ptyId) !== state) {
          return
        }
        const capture = () =>
          this.providerBuffers.await(ptyId, {
            scrollbackRows: state.providerOwnsScrollback ? 0 : this.models.scrollbackRows
          })
        let captured = await capture()
        if (captured.snapshot && captured.snapshot.seq < disposedThrough) {
          // Another reader began this capture earlier: the output since then went with the old model.
          captured = await capture()
        }
        const { snapshot, late } = captured
        if (this.models.live.get(ptyId) !== state) {
          return
        }
        if (!snapshot) {
          trustLiveModel = !missedOutput && retry && late === null
          void late?.then((landed) => {
            if (
              this.models.live.get(ptyId) !== state ||
              this.getLifecycleGeneration(ptyId) !== generation
            ) {
              return
            }
            if (!retry) {
              return
            }
            if (landed) {
              // Live bytes moved this model on, so the late image is stale; capture once more.
              this.replace(ptyId, { missedOutput, retry: false })
            } else if (!missedOutput) {
              // The provider gave nothing, so trust the live model.
              this.providerSnapshotPreferredPtys.delete(ptyId)
            }
          })
          return
        }
        if (snapshot.seq < disposedThrough) {
          return
        }
        const data = `${snapshot.scrollbackAnsi ?? ''}${snapshot.data}`
        // Why: a newer live OSC 7 can arrive while the snapshot is in flight;
        // only seed metadata while no post-correction CWD has won the race.
        if (this.terminalCwds.cwdOf(ptyId) === undefined) {
          this.terminalCwds.recordOutput(ptyId, data)
        }
        // The snapshot's rows only fit its own grid. A resize since then waits in the write chain.
        state.emulator.resize(snapshot.cols, snapshot.rows)
        await state.emulator.write(data)
        if (typeof snapshot.kittyKeyboardFlags === 'number') {
          await state.emulator.applyKittyKeyboardFlags(snapshot.kittyKeyboardFlags)
        }
        if (snapshot.pendingEscapeTailAnsi) {
          await state.emulator.write(withoutExecutedControls(snapshot.pendingEscapeTailAnsi))
        }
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
        // Output queued while the provider answered may already be in its snapshot.
        state.providerSeedSeq = snapshot.seq
        trustLiveModel = true
      })
      .catch(() => {
        // Best-effort: live bytes already chain behind this replacement state.
      })
      .finally(() => {
        if (this.models.live.get(ptyId) !== state) {
          return
        }
        this.hydration.delete(ptyId)
        // A failed seed leaves a partial model even when the provider answered on time.
        if (trustLiveModel) {
          this.providerSnapshotPreferredPtys.delete(ptyId)
        }
      })
  }
}
