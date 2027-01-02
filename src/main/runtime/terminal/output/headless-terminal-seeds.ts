import { setTimeout as delay } from 'node:timers/promises'
import { resumeParserTail } from '../../../daemon/protocol/terminal-snapshot'
import type { PtyAttachScreen } from '../../../providers/pty/events'
import type {
  HeadlessSeedMetadata,
  RuntimeHeadlessTerminal
} from '../records/runtime-terminal-state-records'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { HeadlessTerminalRetention } from './headless-terminal-retention'
import type { HeadlessTerminalModels } from './headless-terminal-models'

type HeadlessTerminalSeedsHost = {
  readonly hydration: Map<string, 'pending' | 'done'>
  /** PTYs whose model holds only part of the terminal, so the provider's own copy counts. */
  readonly providerPreferred: Set<string>
  getController(): RuntimePtyController | null
  getOutputSequence(ptyId: string): number
  /** Seeded bytes count as printed for cwd and recent-output readers. */
  recordOutput(ptyId: string, data: string): void
  getTrackedTitle(ptyId: string): string | null
  applySeededTitle(ptyId: string, title: string): void
}

/** Output waits behind this, so a stuck daemon costs the images rather than the screen. */
const IMAGE_SEED_TIMEOUT_MS = 1_000

/** Fills a new headless model with the history a daemon or a mounted renderer still holds. */
export class HeadlessTerminalSeeds {
  constructor(
    private readonly host: HeadlessTerminalSeedsHost,
    private readonly models: HeadlessTerminalModels,
    private readonly retention: HeadlessTerminalRetention
  ) {}

  // Create emulator state synchronously and chain renderer hydration first so concurrent live bytes cannot be overwritten by a late seed.
  hydrateFromRenderer(ptyId: string): Promise<boolean> | null {
    if (this.host.hydration.has(ptyId)) {
      return null
    }
    const providerSnapshotPreferred = this.host.providerPreferred.has(ptyId)
    if (this.models.live.has(ptyId) && !providerSnapshotPreferred) {
      // Daemon-snapshot seed already populated the emulator — skip hydration.
      this.host.hydration.set(ptyId, 'done')
      return null
    }
    const controller = this.host.getController()
    if (!controller?.serializeBuffer || !controller.hasRendererSerializer) {
      return null
    }
    if (!controller.hasRendererSerializer(ptyId)) {
      // Renderer hasn't registered yet (or never will). Live writes lazy-
      // create the state via HeadlessTerminalLiveOutput.track on this same tick.
      return null
    }

    if (providerSnapshotPreferred) {
      // Why: a stream byte can create a partial model before restored history
      // arrives. A mounted renderer snapshot can safely replace that model.
      this.retention.dispose(ptyId)
    }

    this.host.hydration.set(ptyId, 'pending')
    const dims = this.models.sizeOf(ptyId)
    // Why: hydration writes below never set forwardQueryReplies (main-side
    // replay guard) — renderer-buffer snapshots can embed stale queries.
    const state = this.models.create(ptyId, dims)
    state.outputSequence = this.host.getOutputSequence(ptyId)
    this.models.live.set(ptyId, state)

    // Queue seed before live writes on the same state; awaiting before publishing state would lose concurrent bytes.
    let seeded = false
    state.writeChain = state.writeChain.then(async () => {
      if (this.models.live.get(ptyId) !== state) {
        return
      }
      try {
        // Retain normal-buffer scrollback while a TUI is in alt-screen so pre-TUI history remains restorable (#6106).
        // This emulator's retention: a hidden-output reveal repaints the pane from this model.
        const rendered = await controller.serializeBuffer!(ptyId, {
          scrollbackRows: state.providerOwnsScrollback ? 0 : this.models.scrollbackRows
        })
        if (this.models.live.get(ptyId) !== state || !rendered || rendered.data.length === 0) {
          return
        }
        this.host.recordOutput(ptyId, rendered.data)
        // Resize to renderer's dims so the seed reflows correctly into the
        // emulator's grid, then resize back to PTY dims (if known) so live
        // writes use the correct cell layout.
        if (rendered.cols !== dims.cols || rendered.rows !== dims.rows) {
          state.emulator.resize(rendered.cols, rendered.rows)
        }
        await state.emulator.write(rendered.data)
        if (this.models.live.get(ptyId) !== state) {
          return
        }
        // Why: the renderer parsed live bytes queued behind this seed while serializing; writing them again doubles TUI frames and splits escapes.
        if (typeof rendered.seq === 'number') {
          state.rendererSeedSeq = rendered.seq
        }
        const ptyDims = this.models.reportedSize(ptyId)
        if (ptyDims && (ptyDims.cols !== rendered.cols || ptyDims.rows !== rendered.rows)) {
          state.emulator.resize(ptyDims.cols, ptyDims.rows)
        }
        // Synthetic hook titles bypass xterm; prefer main's tracked title, using renderer title only for a cold tracker.
        state.ownership.seedOwner(undefined, {
          alternateScreen: state.emulator.isAlternateScreen
        })
        const seedTitle = this.host.getTrackedTitle(ptyId) ?? rendered.lastTitle
        if (seedTitle) {
          state.emulator.setLastTitle(seedTitle)
          this.host.applySeededTitle(ptyId, seedTitle)
        }
        this.host.providerPreferred.delete(ptyId)
        seeded = true
      } catch {
        // Hydration is best-effort. Live writes continue via the same
        // writeChain that this catch-arm leaves intact.
      } finally {
        if (this.models.live.get(ptyId) === state) {
          this.host.hydration.set(ptyId, 'done')
        }
      }
    })
    return state.writeChain.then(() => seeded)
  }

  // Adopted daemon sessions need retained-history hydration after relaunch or the empty headless model hides history from mobile.
  seed(
    ptyId: string,
    input: string | PtyAttachScreen,
    size?: { cols: number; rows: number },
    metadata: HeadlessSeedMetadata = {}
  ): void {
    this.retention.attachScreens.delete(ptyId)
    if (!input) {
      return
    }
    const existing = this.models.live.get(ptyId)
    if (existing) {
      // Why: emulator already has live data — re-seeding would duplicate
      // every byte. The seed is only valid when the emulator is fresh.
      if (metadata.preferProviderIfExisting) {
        this.host.providerPreferred.add(ptyId)
      }
      return
    }
    const attached = typeof input === 'string' ? undefined : input
    const data = typeof input === 'string' ? input : input.data
    const dims = attached ?? size ?? this.models.sizeOf(ptyId)
    const state = this.models.create(ptyId, dims)
    const seededSequence = this.host.getOutputSequence(ptyId)
    if (attached) {
      metadata = attached
      state.attachedConnection = attached.connection
      this.host.hydration.set(ptyId, 'pending')
    }
    this.models.live.set(ptyId, state)
    this.host.recordOutput(ptyId, data)
    const finish = (): void => {
      if (attached && this.models.live.get(ptyId) === state) {
        this.host.hydration.set(ptyId, 'done')
      }
    }
    state.writeChain = state.writeChain
      .then(async () => {
        if (this.models.live.get(ptyId) !== state) {
          return
        }
        // Why: seed writes never set forwardQueryReplies — the main-side
        // replay guard. A snapshot containing old queries must answer no one.
        await state.emulator.write(data)
        if (this.models.live.get(ptyId) !== state) {
          return
        }
        // Why only now: a reader comparing sequences must not take the unseeded grid as current.
        state.outputSequence = seededSequence
        // Replay kitty flags after seed data for deterministic parsing; both must remain silent to historical queries.
        if (typeof metadata.kittyKeyboardFlags === 'number') {
          await state.emulator.applyKittyKeyboardFlags(metadata.kittyKeyboardFlags)
          if (this.models.live.get(ptyId) !== state) {
            return
          }
        }
        const tail = attached?.pendingEscapeTailAnsi
        if (tail) {
          await state.emulator.write(tail.startsWith('\x1b') ? resumeParserTail(tail) : tail)
          if (this.models.live.get(ptyId) !== state) {
            return
          }
        }
        if (metadata.cwd !== undefined) {
          state.emulator.setCwd(metadata.cwd)
        }
        if (metadata.oscLinks !== undefined) {
          state.emulator.setRestoredOscLinks(metadata.oscLinks)
        }
        // Why derived from the emulator: the seed bytes bypass ownership.scan,
        // so the scanner must inherit the restored alternate-screen state or a
        // pane seeded mid-TUI never arms its recovery trigger.
        state.ownership.seedOwner(metadata.terminalOwner, {
          alternateScreen: state.emulator.isAlternateScreen
        })
        this.host.providerPreferred.delete(ptyId)
        await this.seedImages(ptyId, state, metadata.providerSeq)
      })
      // Live writes continue even if snapshot replay failed.
      .then(finish, finish)
    state.imagesSeeded = state.writeChain
  }

  /** The seed's text names images whose pixels only the daemon still has once the app restarts. */
  private async seedImages(
    ptyId: string,
    state: RuntimeHeadlessTerminal,
    paintedSeq?: number
  ): Promise<void> {
    const reading = this.host.getController()?.readProviderImages?.(ptyId, paintedSeq)
    if (!reading) {
      return
    }
    const waiting = new AbortController()
    const saved = await Promise.race([
      reading,
      delay(IMAGE_SEED_TIMEOUT_MS, [], { ref: false, signal: waiting.signal })
    ]).finally(() => waiting.abort())
    if (this.models.live.get(ptyId) === state) {
      state.placeholderImages.restore(saved)
    }
  }
}
