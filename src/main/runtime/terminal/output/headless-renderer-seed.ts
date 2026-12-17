import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import { PendingHeadlessTerminal } from './headless-emulator-gate'
import { applyRendererSeed } from './headless-seed-coverage'
import { OrcaRuntimeWithSerializeMainTerminalBuffer } from './terminal-buffer-operations'

export abstract class HeadlessRendererSeed extends OrcaRuntimeWithSerializeMainTerminalBuffer {
  private readonly attemptedRendererGeneration = new WeakMap<RuntimeHeadlessTerminal, number>()

  maybeHydrateHeadlessFromRenderer(ptyId: string, liveStart?: number): Promise<boolean> | null {
    const hydration = this.headlessHydrationState.get(ptyId)
    if (hydration === 'pending' || hydration === 'done') {
      return null
    }
    const existing = this.headlessEmulatorGate.get(ptyId)
    if (existing && !hydration && !this.providerSnapshotPreferredPtys.has(ptyId)) {
      this.headlessHydrationState.set(ptyId, 'done')
      return null
    }
    const controller = this.ptyController
    if (!controller?.serializeBuffer || !controller.hasRendererSerializer?.(ptyId)) {
      return null
    }
    const rendererGeneration = controller.getRendererSerializerGeneration?.(ptyId) ?? 0
    // A stale serializer must not stall every write. Retry on demand or after a new registration.
    if (
      liveStart !== undefined &&
      hydration === 'incomplete' &&
      (!existing ||
        existing instanceof PendingHeadlessTerminal ||
        (this.attemptedRendererGeneration.get(existing) ?? rendererGeneration) ===
          rendererGeneration)
    ) {
      return null
    }

    this.headlessHydrationState.set(ptyId, 'pending')
    const grid = this.getTerminalSize(ptyId)
    const sequence = this.getPtyOutputSequence(ptyId)
    const offset = this.providerSequenceOffsetByPtyId.get(ptyId)
    const model = existing ?? this.getOrCreateHeadlessTerminal(ptyId, grid ?? undefined)
    const hydrate = (state: RuntimeHeadlessTerminal): Promise<boolean> => {
      const current = () =>
        this.headlessTerminals.get(ptyId) === state &&
        this.providerSequenceOffsetByPtyId.get(ptyId) === offset
      this.attemptedRendererGeneration.set(state, rendererGeneration)
      let seeded = false
      // The seed owns its slot in the chain before live output can queue behind it.
      state.writeChain = state.writeChain.then(async () => {
        try {
          if (!current()) {
            return
          }
          const rendered = await controller.serializeBuffer!(ptyId, {
            scrollbackRows: state.providerOwnsScrollback ? 0 : this.headlessTerminalScrollbackRows
          })
          if (!current() || !rendered?.data) {
            return
          }
          const firstQueued = liveStart ?? sequence
          const unchanged = liveStart === undefined && this.getPtyOutputSequence(ptyId) === sequence
          // Without a cut, old history is uncertain. The live stream remains intact.
          if (
            rendered.seq === undefined
              ? !unchanged || firstQueued > 0
              : !Number.isSafeInteger(rendered.seq) || rendered.seq < firstQueued
          ) {
            return
          }
          // A resize queued behind the capture may already be reflected in the image.
          const size = this.getTerminalSize(ptyId)
          const sameGrid = size?.cols === grid?.cols && size?.rows === grid?.rows
          await applyRendererSeed(state, rendered, sameGrid ? grid : null, Boolean(existing))
          if (!current()) {
            return
          }
          if (unchanged && this.getPtyOutputSequence(ptyId) === sequence) {
            this.recordOsc7MetadataForPty(ptyId, rendered.data)
            this.recordRecentPtyOutput(ptyId, rendered.data)
          }
          const seedTitle = this.getTrackedRawTitleForPty(ptyId) ?? rendered.lastTitle
          if (seedTitle) {
            state.emulator.setLastTitle(seedTitle)
            this.applySeededAgentStatus(ptyId, seedTitle)
          }
          this.providerSnapshotPreferredPtys.delete(ptyId)
          seeded = true
        } catch {
          // Renderer teardown must leave queued live output runnable.
        } finally {
          if (this.headlessTerminals.get(ptyId) === state) {
            this.headlessHydrationState.set(ptyId, seeded ? 'done' : 'incomplete')
          }
        }
      })
      return state.writeChain.then(() => seeded)
    }
    return model instanceof PendingHeadlessTerminal
      ? model.deferResult(hydrate, false)
      : hydrate(model)
  }
}
