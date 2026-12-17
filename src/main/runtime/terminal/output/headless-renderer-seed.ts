import type {
  RuntimeHeadlessTerminal,
  RuntimeTerminalBufferSnapshot
} from '../records/runtime-terminal-state-records'
import { PendingHeadlessTerminal } from './headless-emulator-gate'
import { applyRendererSeed } from './headless-seed-coverage'
import { OrcaRuntimeWithSerializeMainTerminalBuffer } from './terminal-buffer-operations'
import { MOBILE_SNAPSHOT_BYTE_BUDGET } from './mobile-scrollback-limits'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'

type RendererFrame = Omit<RuntimeTerminalBufferSnapshot, 'source'> & { source: 'renderer' }
type RendererCapture = {
  controller: RuntimePtyController
  generation: number
  serializer: number
  sequence: number
  requestedRows: number
  historyRows: number
  offset?: number
  frame: RendererFrame
}

export abstract class HeadlessRendererSeed extends OrcaRuntimeWithSerializeMainTerminalBuffer {
  private readonly attemptedRendererGeneration = new WeakMap<RuntimeHeadlessTerminal, number>()

  protected readonly unsequencedHistory = new WeakMap<RuntimeHeadlessTerminal, RendererCapture>()

  async serializeRendererTerminalBuffer(
    ptyId: string,
    opts: { scrollbackRows?: number } = {}
  ): Promise<RendererFrame | null> {
    const controller = this.ptyController
    if (!controller?.serializeBuffer || controller.hasRendererSerializer?.(ptyId) === false) {
      return null
    }
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const serializer = controller.getRendererSerializerGeneration?.(ptyId) ?? 0
    const sequence = this.getPtyOutputSequence(ptyId)
    const tail = this.ptyEscapeTailByPtyId.get(ptyId)?.tail
    const offset = this.providerSequenceOffsetByPtyId.get(ptyId)
    const state = this.headlessTerminals.get(ptyId)
    const cached = state && this.unsequencedHistory.get(state)
    const rows = opts.scrollbackRows ?? 0
    const grid = this.getTerminalSize(ptyId)
    const reuse =
      cached?.controller === controller &&
      cached.generation === generation &&
      cached.serializer === serializer &&
      cached.sequence === sequence &&
      cached.offset === offset &&
      cached.requestedRows >= rows &&
      cached.historyRows <= rows &&
      cached.frame.cols === grid?.cols &&
      cached.frame.rows === grid?.rows
    try {
      const image: RuntimeTerminalBufferSnapshot | null = reuse
        ? cached.frame
        : await controller.serializeBuffer(ptyId, opts)
      const received = this.getPtyOutputSequence(ptyId)
      if (
        !image ||
        this.ptyController !== controller ||
        this.ptyLifecycleGenerationById.get(ptyId) !== generation ||
        this.providerSequenceOffsetByPtyId.get(ptyId) !== offset ||
        controller.hasRendererSerializer?.(ptyId) === false ||
        (controller.getRendererSerializerGeneration?.(ptyId) ?? 0) !== serializer ||
        (image.seq !== undefined &&
          (!Number.isSafeInteger(image.seq) || image.seq < 0 || image.seq > received))
      ) {
        return null
      }
      const frame: RendererFrame = { ...image, source: 'renderer' }
      if (
        state &&
        frame.seq === undefined &&
        sequence > 0 &&
        received === sequence &&
        !tail &&
        !frame.pendingEscapeTailAnsi &&
        grid?.cols === frame.cols &&
        grid.rows === frame.rows &&
        !this.providerSnapshotPreferredPtys.has(ptyId) &&
        !state.unrepaintedReflowGrid
      ) {
        // Legacy serializers can prove a plain transcript only when the entire live stream is its final lines.
        const live = this.readRecentTerminalOutput(ptyId)
        const historyRows = live?.length === sequence ? matchingHistoryRows(frame, live) : null
        if (historyRows !== null) {
          if (!reuse && frame.data.length * 2 <= MOBILE_SNAPSHOT_BYTE_BUDGET) {
            this.unsequencedHistory.set(state, {
              controller,
              generation,
              serializer,
              sequence,
              requestedRows: rows,
              historyRows,
              offset,
              frame
            })
          }
          if (
            state.outputSequence === sequence &&
            !state.emulator.isAlternateScreen &&
            !state.emulator.isSynchronizedOutput
          ) {
            return this.preferTrackedLastTitle(ptyId, {
              ...frame,
              seq: sequence,
              cwd: frame.cwd ?? this.terminalCwdByPtyId.get(ptyId)
            })
          }
        }
      }
      const pendingEscapeTailAnsi =
        frame.pendingEscapeTailAnsi ??
        (frame.seq === received
          ? this.ptyEscapeTailByPtyId.get(ptyId)?.tail
          : frame.seq === sequence
            ? tail
            : undefined)
      return this.preferTrackedLastTitle(ptyId, {
        ...frame,
        cwd: frame.cwd ?? this.terminalCwdByPtyId.get(ptyId),
        ...(pendingEscapeTailAnsi ? { pendingEscapeTailAnsi } : {})
      })
    } catch {
      return null
    }
  }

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
    if (liveStart !== undefined && existing && !(existing instanceof PendingHeadlessTerminal)) {
      this.unsequencedHistory.delete(existing)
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
        this.attemptedRendererGeneration.get(existing) === rendererGeneration)
    ) {
      return null
    }

    this.headlessHydrationState.set(ptyId, 'pending')
    const grid = this.getTerminalSize(ptyId)
    const sequence = this.getPtyOutputSequence(ptyId)
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const offset = this.providerSequenceOffsetByPtyId.get(ptyId)
    const model = existing ?? this.getOrCreateHeadlessTerminal(ptyId, grid ?? undefined)
    const hydrate = (state: RuntimeHeadlessTerminal): Promise<boolean> => {
      const current = () =>
        this.headlessTerminals.get(ptyId) === state &&
        this.ptyLifecycleGenerationById.get(ptyId) === generation &&
        this.ptyController === controller &&
        controller.hasRendererSerializer?.(ptyId) === true &&
        (controller.getRendererSerializerGeneration?.(ptyId) ?? 0) === rendererGeneration &&
        this.providerSequenceOffsetByPtyId.get(ptyId) === offset
      this.attemptedRendererGeneration.set(state, rendererGeneration)
      let seeded = false
      // The seed owns its slot in the chain before live output can queue behind it.
      state.writeChain = state.writeChain.then(async () => {
        try {
          if (!current()) {
            return
          }
          const rendered = await this.serializeRendererTerminalBuffer(ptyId, {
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
              : rendered.seq < firstQueued || rendered.seq > this.getPtyOutputSequence(ptyId)
          ) {
            return
          }
          // A resize queued behind the capture may already be reflected in the image.
          const size = this.getTerminalSize(ptyId)
          const sameGrid = size?.cols === grid?.cols && size?.rows === grid?.rows
          if (
            !(await applyRendererSeed(state, rendered, sameGrid ? grid : null, current)) ||
            !current()
          ) {
            return
          }
          this.unsequencedHistory.delete(state)
          if (unchanged && sequence === 0 && this.getPtyOutputSequence(ptyId) === sequence) {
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

function matchingHistoryRows(frame: RendererFrame, live: string): number | null {
  const { data, cols, rows } = frame
  const escape = data.indexOf('\x1b')
  const text = escape === -1 ? data : data.slice(0, escape)
  if (text !== live && !text.endsWith(`\r\n${live}`)) {
    return null
  }
  const lines = text.split('\r\n')
  if (lines.some((line) => line.length >= cols || !/^[ -~]*$/.test(line))) {
    return null
  }
  // The desktop serializer may finish plain text with an absolute cursor restore.
  const cursor = `\x1b[${Math.min(lines.length, rows)};${lines.at(-1)!.length + 1}H`
  if (escape !== -1 && data.slice(escape) !== cursor) {
    return null
  }
  return Math.max(0, lines.length - rows)
}
