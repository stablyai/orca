import { PendingHeadlessTerminal, type HeadlessTerminalModel } from './headless-emulator-gate'
import { OrcaRuntimeWithCreatePtyHeadlessTerminalState } from './headless-terminal-state'
import type { TerminalOscLinkRange } from '../../../../shared/terminal/links/terminal-osc-link-ranges'
import type {
  PtyHistorySeed,
  PtyProviderBufferSnapshot,
  PtyProviderBufferSnapshotOptions
} from '../../../providers/pty/provider-contract'
import { DAEMON_SESSION_SCROLLBACK_ROWS } from '../../../daemon/sessions/daemon-session-scrollback-window'
import type {
  ProviderTerminalBufferWait,
  RuntimeTerminalBufferOptions,
  RuntimeTerminalBufferSnapshot
} from '../records/runtime-terminal-state-records'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { AUTHORITATIVE_TERMINAL_SNAPSHOT_TIMEOUT_MS } from './provider-snapshot-budget'

const AGENT_RESTART_SEED_READ_TIMEOUT_MS = 5_000

export abstract class OrcaRuntimeWithSerializeTerminalBufferFromAvailableState extends OrcaRuntimeWithCreatePtyHeadlessTerminalState {
  protected abstract captureProviderTerminalBuffer(
    ptyId: string,
    opts: PtyProviderBufferSnapshotOptions,
    generation: number
  ): Promise<PtyProviderBufferSnapshot | null>

  protected abstract readableHeadlessTerminal(ptyId: string): HeadlessTerminalModel | undefined

  protected async serializeTerminalBufferFromAvailableState(
    ptyId: string,
    { requireRendererCoverage, ...opts }: RuntimeTerminalBufferOptions = {},
    includeEmpty = false
  ): Promise<RuntimeTerminalBufferSnapshot | null> {
    const rendererFrame = async () => {
      const frame = await this.serializeRendererTerminalBuffer(ptyId, opts)
      if (!frame || !requireRendererCoverage) {
        return frame
      }
      // Stream replay has no cut point for an unsequenced image overlapping live output.
      return (frame.seq ?? 0) === this.getPtyOutputSequence(ptyId) ? frame : null
    }
    const model = this.readableHeadlessTerminal(ptyId)
    const headless = () => this.serializeHeadlessTerminalBuffer(ptyId, { ...opts, includeEmpty })
    if (model && !this.headlessEmulatorGate.has(ptyId)) {
      return headless()
    }
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const state = model instanceof PendingHeadlessTerminal ? await model.ready.promise : model
    if (
      model instanceof PendingHeadlessTerminal ||
      this.headlessHydrationState.get(ptyId) === 'pending'
    ) {
      await state?.writeChain
    }
    // Overflow can retire a pending mirror and start a partial successor in the same generation.
    const current = () =>
      this.ptyLifecycleGenerationById.get(ptyId) === generation &&
      (!state || this.readableHeadlessTerminal(ptyId) === state)
    // A publication may follow its own held image through exit, never a replacement PTY.
    const held = () =>
      state &&
      !this.headlessEmulatorGate.has(ptyId) &&
      this.readableHeadlessTerminal(ptyId) === state
    if (!current()) {
      return held() ? headless() : null
    }

    const partial = this.providerSnapshotPreferredPtys.has(ptyId)
    if (partial || ((opts.scrollbackRows ?? 0) > 0 && state?.providerOwnsScrollback)) {
      const provider = await this.serializeProviderTerminalBuffer(ptyId, opts)
      if (!current()) {
        return held() ? headless() : null
      }
      if (provider) {
        return provider
      }
      if (partial) {
        const renderer = await rendererFrame()
        if (!current()) {
          return held() ? headless() : null
        }
        return renderer ?? headless()
      }
    }
    const snapshot = await headless()
    if (!current()) {
      return held() ? snapshot : null
    }
    if (snapshot) {
      return snapshot
    }

    const renderer = await rendererFrame()
    if (!current()) {
      return null
    }
    if (renderer && (includeEmpty || renderer.data.length > 0)) {
      return renderer
    }
    // A parked renderer can register an empty grid before its retained history arrives.
    const provider = await this.serializeProviderTerminalBuffer(ptyId, opts)
    if (!current()) {
      return null
    }
    return !renderer || provider?.data || provider?.scrollbackAnsi ? provider : renderer
  }

  async serializeRendererTerminalBuffer(
    ptyId: string,
    opts: { scrollbackRows?: number } = {}
  ): Promise<{
    data: string
    frameRestoreAnsi?: string
    cols: number
    rows: number
    seq?: number
    cwd?: string | null
    lastTitle?: string
    source?: 'renderer'
    oscLinks?: TerminalOscLinkRange[]
    pendingEscapeTailAnsi?: string
    kittyKeyboardFlags?: number
  } | null> {
    if (this.ptyController?.hasRendererSerializer?.(ptyId) === false) {
      return null
    }
    let rendererSnapshot: {
      data: string
      cols: number
      rows: number
      seq?: number
      cwd?: string | null
      lastTitle?: string
      oscLinks?: TerminalOscLinkRange[]
      pendingEscapeTailAnsi?: string
      kittyKeyboardFlags?: number
    } | null = null
    try {
      rendererSnapshot = await (this.ptyController?.serializeBuffer?.(ptyId, {
        scrollbackRows: opts.scrollbackRows
      }) ?? Promise.resolve(null))
    } catch {
      // Why: terminal snapshots should not depend on a mounted renderer pane.
      // If renderer serialization races reload/unmount, callers can still use
      // their existing null fallback paths.
    }
    return rendererSnapshot
      ? this.preferTrackedLastTitle(ptyId, {
          ...rendererSnapshot,
          cwd: rendererSnapshot.cwd ?? this.terminalCwdByPtyId.get(ptyId),
          source: 'renderer' as const,
          ...(rendererSnapshot.pendingEscapeTailAnsi
            ? { pendingEscapeTailAnsi: rendererSnapshot.pendingEscapeTailAnsi }
            : {})
        })
      : null
  }

  protected async serializeProviderTerminalBuffer(
    ptyId: string,
    opts: PtyProviderBufferSnapshotOptions = {},
    wait: { timeoutMs?: number; retireOnTimeout?: boolean } = {}
  ): Promise<PtyProviderBufferSnapshot | null> {
    return (await this.awaitProviderTerminalBuffer(ptyId, opts, wait)).snapshot
  }

  /** `late` is the capture still running when the bounded wait gave up, so a caller can act once it lands. */
  protected async awaitProviderTerminalBuffer(
    ptyId: string,
    opts: PtyProviderBufferSnapshotOptions = {},
    wait: { timeoutMs?: number; retireOnTimeout?: boolean } = {}
  ): Promise<ProviderTerminalBufferWait> {
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const scrollbackRows = opts.visibleProjection
      ? 0
      : Math.max(0, Math.floor(opts.scrollbackRows ?? 0))
    const acquisitions = this.providerBufferAcquisitionsByPtyId.get(ptyId) ?? {}
    // Replay readers need ANSI even while a visible projection is pending.
    const kind =
      opts.visibleProjection && this.ptyController?.supportsVisibleProjectionSnapshot?.(ptyId)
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
    if (
      acquisition?.generation !== generation ||
      (!acquisition.timedOut && acquisition.scrollbackRows < scrollbackRows)
    ) {
      const captureOptions =
        opts.visibleProjection && kind === 'ansi' ? { scrollbackRows: 0 } : opts
      const promise = this.captureProviderTerminalBuffer(ptyId, captureOptions, generation)
      acquisition = { generation, scrollbackRows, promise, timedOut: false }
      acquisitions[kind] = acquisition
      this.providerBufferAcquisitionsByPtyId.set(ptyId, acquisitions)
      void promise.finally(() => {
        if (acquisitions[kind] === acquisition) {
          delete acquisitions[kind]
          if (
            !acquisitions.ansi &&
            !acquisitions.visible &&
            this.providerBufferAcquisitionsByPtyId.get(ptyId) === acquisitions
          ) {
            this.providerBufferAcquisitionsByPtyId.delete(ptyId)
          }
        }
      })
    }
    if (acquisition.timedOut) {
      return { snapshot: null, late: acquisition.promise }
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
      return { snapshot: null, late: acquisition.promise }
    }
    return { snapshot: result.value, late: null }
  }

  protected async captureAgentRestartHistorySeed(
    ptyId: string
  ): Promise<{ busy: true } | { busy: false; historySeed?: PtyHistorySeed }> {
    const seedWait = await this.awaitProviderTerminalBuffer(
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
}
