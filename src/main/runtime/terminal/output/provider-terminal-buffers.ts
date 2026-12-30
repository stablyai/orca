import type {
  PtyHistorySeed,
  PtyProviderBufferSnapshot,
  PtyProviderBufferSnapshotOptions
} from '../../../providers/pty/provider-contract'
import { DAEMON_SESSION_SCROLLBACK_ROWS } from '../../../daemon/sessions/daemon-session-scrollback-window'
import { TerminalKittyKeyboardModeTracker } from '#shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type {
  ProviderBufferAcquisition,
  ProviderTerminalBufferWait
} from '../records/runtime-terminal-state-records'
import { AUTHORITATIVE_TERMINAL_SNAPSHOT_TIMEOUT_MS } from './provider-snapshot-budget'

const AGENT_RESTART_SEED_READ_TIMEOUT_MS = 5_000

export type ProviderTerminalBuffersHost = {
  getController(): RuntimePtyController | null
  getLifecycleGeneration(ptyId: string): number
  /** False too once the PTY's generation is forgotten. */
  isCurrentGeneration(ptyId: string, generation: number): boolean
  adoptModeTracker(ptyId: string, tracker: TerminalKittyKeyboardModeTracker): void
  translateSequence(ptyId: string, providerSequence: number): number
  getOutputSequence(ptyId: string): number
  preferTrackedLastTitle<T extends { lastTitle?: string }>(ptyId: string, snapshot: T): T
}

/** Reads terminal buffers from the PTY's provider, sharing one capture among its concurrent readers. */
export class ProviderTerminalBuffers {
  private readonly modeScans = new Map<
    string,
    { tracker: TerminalKittyKeyboardModeTracker; pendingCaptures: number }
  >()
  private readonly acquisitions = new Map<
    string,
    { ansi?: ProviderBufferAcquisition; visible?: ProviderBufferAcquisition }
  >()
  private readonly liveModeSwitches = new WeakSet<PtyProviderBufferSnapshot>()

  constructor(private readonly host: ProviderTerminalBuffersHost) {}

  async serialize(
    ptyId: string,
    opts: PtyProviderBufferSnapshotOptions = {},
    wait: { timeoutMs?: number; retireOnTimeout?: boolean } = {}
  ): Promise<PtyProviderBufferSnapshot | null> {
    return (await this.await(ptyId, opts, wait)).snapshot
  }

  /** `late` is the capture still running when the bounded wait gave up, so a caller can act once it lands. */
  async await(
    ptyId: string,
    opts: PtyProviderBufferSnapshotOptions = {},
    wait: { timeoutMs?: number; retireOnTimeout?: boolean } = {}
  ): Promise<ProviderTerminalBufferWait> {
    const askedAt = performance.now()
    const alreadyOutput = this.host.getOutputSequence(ptyId)
    const generation = this.host.getLifecycleGeneration(ptyId)
    const { joined, ...read } = await this.readShared(ptyId, opts, wait)
    if (!joined || opts.visibleProjection || !read.snapshot || read.snapshot.seq >= alreadyOutput) {
      return read
    }
    // The joined capture began before output this reader may already show; the next one has it.
    const timeoutMs = wait.timeoutMs ?? AUTHORITATIVE_TERMINAL_SNAPSHOT_TIMEOUT_MS
    const { snapshot, late } = await this.readShared(ptyId, opts, {
      // Its wait is shorter than a full one, so running out does not make the capture hopeless for others.
      timeoutMs: Math.max(0, timeoutMs - (performance.now() - askedAt))
    })
    // The older picture has the history, which the host's own copy lacks.
    return snapshot || !this.host.isCurrentGeneration(ptyId, generation) ? { snapshot, late } : read
  }

  private async readShared(
    ptyId: string,
    opts: PtyProviderBufferSnapshotOptions,
    wait: { timeoutMs?: number; retireOnTimeout?: boolean }
  ): Promise<ProviderTerminalBufferWait & { joined: boolean }> {
    const generation = this.host.getLifecycleGeneration(ptyId)
    const scrollbackRows = opts.visibleProjection
      ? 0
      : Math.max(0, Math.floor(opts.scrollbackRows ?? 0))
    const acquisitions = this.acquisitions.get(ptyId) ?? {}
    // Replay readers need ANSI even while a visible projection is pending.
    const kind =
      opts.visibleProjection &&
      this.host.getController()?.supportsVisibleProjectionSnapshot?.(ptyId)
        ? 'visible'
        : 'ansi'
    let acquisition = acquisitions[kind]
    const ansi = acquisitions.ansi
    if (
      kind === 'visible' &&
      (acquisition?.generation !== generation || acquisition.timedOut) &&
      ansi?.generation === generation &&
      !ansi.timedOut
    ) {
      acquisition = ansi
    }
    const joined =
      acquisition?.generation === generation &&
      (acquisition.timedOut || acquisition.scrollbackRows >= scrollbackRows)
    if (!acquisition || !joined) {
      const captureOptions =
        opts.visibleProjection && kind === 'ansi' ? { scrollbackRows: 0 } : opts
      const promise = this.capture(ptyId, captureOptions, generation)
      acquisition = { generation, scrollbackRows, promise, timedOut: false }
      acquisitions[kind] = acquisition
      this.acquisitions.set(ptyId, acquisitions)
      void promise.finally(() => {
        if (acquisitions[kind] === acquisition) {
          delete acquisitions[kind]
          if (
            !acquisitions.ansi &&
            !acquisitions.visible &&
            this.acquisitions.get(ptyId) === acquisitions
          ) {
            this.acquisitions.delete(ptyId)
          }
        }
      })
    }
    if (acquisition.timedOut) {
      return { snapshot: null, late: acquisition.promise, joined }
    }
    // Every reader shares this bound: a provider that never answers must not hold its caller.
    const result = await withTimeout<
      { settled: true; value: PtyProviderBufferSnapshot | null } | { settled: false }
    >(
      acquisition.promise.then((value) => ({ settled: true as const, value })),
      wait.timeoutMs ?? AUTHORITATIVE_TERMINAL_SNAPSHOT_TIMEOUT_MS,
      { settled: false as const }
    )
    if (!result.settled) {
      if (wait.retireOnTimeout) {
        acquisition.timedOut = true
      }
      return { snapshot: null, late: acquisition.promise, joined }
    }
    return { snapshot: result.value, late: null, joined }
  }

  /** The provider's history for an agent restart; busy while a capture is still running. */
  async captureRestartHistorySeed(
    ptyId: string
  ): Promise<{ busy: true } | { busy: false; historySeed?: PtyHistorySeed }> {
    const seedWait = await this.await(
      ptyId,
      { scrollbackRows: DAEMON_SESSION_SCROLLBACK_ROWS },
      { timeoutMs: AGENT_RESTART_SEED_READ_TIMEOUT_MS }
    )
    if (seedWait.late !== null) {
      return { busy: true }
    }
    const snapshot = seedWait.snapshot
    return {
      busy: false,
      ...(snapshot
        ? {
            historySeed: {
              data: snapshot.data,
              scrollbackAnsi: snapshot.scrollbackAnsi,
              alternateScreen: snapshot.alternateScreen,
              cols: snapshot.cols,
              rows: snapshot.rows
            }
          }
        : {})
    }
  }

  private async capture(
    ptyId: string,
    opts: PtyProviderBufferSnapshotOptions,
    generation: number
  ): Promise<PtyProviderBufferSnapshot | null> {
    let liveModeScan = this.modeScans.get(ptyId)
    if (!liveModeScan) {
      liveModeScan = { tracker: new TerminalKittyKeyboardModeTracker(), pendingCaptures: 0 }
      this.modeScans.set(ptyId, liveModeScan)
    }
    liveModeScan.pendingCaptures++
    const liveModeTracker = liveModeScan.tracker
    const captureStart = liveModeTracker.scanPosition
    try {
      // Why: daemon PTYs survive an app relaunch before any renderer mounts.
      // Mobile still needs their retained history without navigating desktop.
      const snapshot = await this.host.getController()?.serializeProviderBuffer?.(ptyId, opts)
      if (!snapshot || !this.host.isCurrentGeneration(ptyId, generation)) {
        return null
      }
      const snapshotModeTracker = new TerminalKittyKeyboardModeTracker()
      if (typeof snapshot.alternateScreen === 'boolean') {
        snapshotModeTracker.scan(snapshot.alternateScreen ? '\x1b[?1049h' : '\x1b[?1049l')
      } else {
        // Why: older providers omit mode metadata, but their ANSI snapshot
        // still carries the DECSET/DECRST needed to classify the active screen.
        snapshotModeTracker.scanReplay(snapshot.data)
      }
      const observedSnapshotMode = snapshotModeTracker.hasObservedAlternateScreenSwitch
      const observedLiveMode = liveModeTracker.hasObservedAlternateScreenSwitchSince(captureStart)
      let effectiveAlternateScreen: boolean | undefined
      if (observedSnapshotMode || observedLiveMode) {
        const modeTracker = new TerminalKittyKeyboardModeTracker()
        if (observedSnapshotMode) {
          modeTracker.scan(snapshotModeTracker.isAlternateScreen ? '\x1b[?1049h' : '\x1b[?1049l')
        }
        // Why: stream bytes received after the request began can be newer
        // than snapshot metadata, so an observed live transition wins.
        if (observedLiveMode) {
          modeTracker.scan(liveModeTracker.isAlternateScreen ? '\x1b[?1049h' : '\x1b[?1049l')
        }
        this.host.adoptModeTracker(ptyId, modeTracker)
        effectiveAlternateScreen = modeTracker.isAlternateScreen
      }
      const reconciledSnapshot = this.host.preferTrackedLastTitle(ptyId, {
        ...snapshot,
        seq: this.host.translateSequence(ptyId, snapshot.seq),
        ...(effectiveAlternateScreen !== undefined
          ? { alternateScreen: effectiveAlternateScreen }
          : {})
      })
      if (observedLiveMode) {
        this.liveModeSwitches.add(reconciledSnapshot)
      }
      return reconciledSnapshot
    } catch {
      return null
    } finally {
      liveModeScan.pendingCaptures--
      if (liveModeScan.pendingCaptures === 0 && this.modeScans.get(ptyId) === liveModeScan) {
        this.modeScans.delete(ptyId)
      }
    }
  }

  /** Whether live output switched screen modes while this snapshot was being captured. */
  sawLiveModeSwitch(snapshot: PtyProviderBufferSnapshot): boolean {
    return this.liveModeSwitches.has(snapshot)
  }

  /** Live bytes for the mode scans of captures still in flight. */
  scanLiveModes(ptyId: string, data: string): void {
    this.modeScans.get(ptyId)?.tracker.scan(data)
  }

  dropModeScan(ptyId: string): void {
    this.modeScans.delete(ptyId)
  }

  dropAcquisitions(ptyId: string): void {
    this.acquisitions.delete(ptyId)
  }

  forget(ptyId: string): void {
    this.dropModeScan(ptyId)
    this.dropAcquisitions(ptyId)
  }
}
