import { onHeadlessReady } from './headless-emulator-gate'
import { OrcaRuntimeWithMaybeHydrateHeadlessFromRenderer } from './headless-terminal-hydration'

export abstract class HeadlessProviderSeed extends OrcaRuntimeWithMaybeHydrateHeadlessFromRenderer {
  protected replaceHeadlessTerminalAfterExecutionContextChange(
    ptyId: string,
    retryLateSeed = true
  ): void {
    const grid = this.getTerminalSize(ptyId)
    const prior = this.providerBufferAcquisitionsByPtyId.get(ptyId)?.ansi
    const boundary = this.getPtyOutputSequence(ptyId)
    const tail = this.ptyEscapeTailByPtyId.get(ptyId)?.tail
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const offset = this.providerSequenceOffsetByPtyId.get(ptyId)
    this.disposeHeadlessTerminal(ptyId)
    this.providerSnapshotPreferredPtys.add(ptyId)
    this.headlessHydrationState.set(ptyId, 'pending')
    onHeadlessReady(this.getOrCreateHeadlessTerminal(ptyId), (state) => {
      const current = () =>
        this.headlessTerminals.get(ptyId) === state &&
        this.ptyLifecycleGenerationById.get(ptyId) === generation &&
        this.providerSequenceOffsetByPtyId.get(ptyId) === offset
      let seeded = false
      state.writeChain = state.writeChain
        .then(async () => {
          if (!current()) {
            return
          }
          let shared = prior && this.providerBufferAcquisitionsByPtyId.get(ptyId)?.ansi === prior
          let capture = await this.awaitProviderTerminalBuffer(ptyId)
          // A shared capture may predate bytes the discarded mirror alone received.
          if (current() && capture.snapshot && capture.snapshot.seq < boundary) {
            shared = false
            capture = await this.awaitProviderTerminalBuffer(ptyId)
          }
          if (!current()) {
            return
          }
          const { snapshot, late } = capture
          if (!snapshot || !Number.isSafeInteger(snapshot.seq) || snapshot.seq < boundary) {
            if (retryLateSeed && late) {
              void late.then((landed) => {
                if (
                  landed &&
                  current() &&
                  this.headlessHydrationState.get(ptyId) === 'incomplete'
                ) {
                  this.replaceHeadlessTerminalAfterExecutionContextChange(ptyId, false)
                }
              })
            }
            return
          }
          const data = (snapshot.scrollbackAnsi ?? '') + snapshot.data
          if (!this.terminalCwdByPtyId.has(ptyId)) {
            this.recordOsc7MetadataForPty(ptyId, data)
          }
          // Absolute cursor moves are meaningful only on the grid that produced the image.
          state.emulator.resize(snapshot.cols, snapshot.rows)
          await state.emulator.write(data)
          if (snapshot.kittyKeyboardFlags !== undefined) {
            await state.emulator.applyKittyKeyboardFlags(snapshot.kittyKeyboardFlags)
          }
          const size = this.getTerminalSize(ptyId)
          // An older shared frame must return to the correction grid before later queued resizes.
          if (grid && (shared || size?.cols !== snapshot.cols || size.rows !== snapshot.rows)) {
            state.emulator.resize(grid.cols, grid.rows)
          }
          if (!current()) {
            return
          }
          if (snapshot.cwd !== undefined) {
            state.emulator.setCwd(snapshot.cwd)
            if (!this.terminalCwdByPtyId.has(ptyId) && snapshot.cwd?.trim()) {
              this.terminalCwdByPtyId.set(ptyId, snapshot.cwd)
            }
          }
          if (snapshot.oscLinks !== undefined) {
            state.emulator.setRestoredOscLinks(snapshot.oscLinks)
          }
          state.ownership.seedOwner(snapshot.terminalOwner, {
            alternateScreen: state.emulator.isAlternateScreen
          })
          state.outputSequence = snapshot.seq
          state.seedCoverage = {
            seq: snapshot.seq,
            escapeTail:
              snapshot.pendingEscapeTailAnsi ?? (snapshot.seq === boundary ? tail : undefined)
          }
          this.providerSnapshotPreferredPtys.delete(ptyId)
          seeded = true
        })
        .catch(() => {
          // Keep the live suffix runnable and the mirror explicitly incomplete.
        })
        .finally(() => {
          if (this.headlessTerminals.get(ptyId) === state) {
            this.headlessHydrationState.set(ptyId, seeded ? 'done' : 'incomplete')
          }
        })
    })
  }
}
