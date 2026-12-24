import { OrcaRuntimeWithCreatePtyHeadlessTerminalState } from './headless-terminal-state'
import type { TerminalOscLinkRange } from '../../../../shared/terminal/links/terminal-osc-link-ranges'
import type {
  PtyHistorySeed,
  PtyProviderBufferSnapshot,
  PtyProviderBufferSnapshotOptions
} from '../../../providers/pty/provider-contract'
import { DAEMON_SESSION_SCROLLBACK_ROWS } from '../../../daemon/sessions/daemon-session-scrollback-window'
import type {
  ProviderBufferWaitOptions,
  ProviderTerminalBufferWait
} from '../records/runtime-terminal-state-records'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '../../../../shared/terminal/replay/terminal-scrollback-policy'
import { AUTHORITATIVE_TERMINAL_SNAPSHOT_TIMEOUT_MS } from './provider-snapshot-budget'

const AGENT_RESTART_SEED_READ_TIMEOUT_MS = 5_000

export abstract class OrcaRuntimeWithSerializeTerminalBufferFromAvailableState extends OrcaRuntimeWithCreatePtyHeadlessTerminalState {
  protected abstract captureProviderTerminalBuffer(
    ptyId: string,
    opts: PtyProviderBufferSnapshotOptions,
    generation: number
  ): Promise<PtyProviderBufferSnapshot | null>

  protected async serializeTerminalBufferFromAvailableState(
    ptyId: string,
    opts: { scrollbackRows?: number } = {}
  ): Promise<{
    data: string
    frameRestoreAnsi?: string
    cols: number
    rows: number
    cwd?: string | null
    lastTitle?: string
    seq?: number
    source?: 'headless' | 'renderer'
    oscLinks?: TerminalOscLinkRange[]
    alternateScreen?: boolean
    pendingEscapeTailAnsi?: string
    kittyKeyboardFlags?: number
    terminalOwner?: 'shell'
  } | null> {
    const restoredSnapshot = await this.serializePreferredRestoredTerminalBuffer(ptyId, opts)
    if (restoredSnapshot) {
      return restoredSnapshot
    }
    const headlessSnapshot = await this.serializeHeadlessTerminalBuffer(ptyId, opts)
    if (headlessSnapshot) {
      return headlessSnapshot
    }

    const rendererSnapshot = await this.serializeRendererTerminalBuffer(ptyId, opts)
    if (!rendererSnapshot) {
      return this.serializeProviderTerminalBuffer(ptyId, opts)
    }
    if (rendererSnapshot.data.length > 0) {
      return rendererSnapshot
    }
    // Why: parked desktop panes register serializers before their xterm has
    // hydrated. Treat that empty shell as provisional so retained provider
    // history can restore mobile without forcing the desktop pane to mount.
    const providerSnapshot = await this.serializeProviderTerminalBuffer(ptyId, opts)
    return providerSnapshot &&
      (providerSnapshot.data.length > 0 || Boolean(providerSnapshot.scrollbackAnsi))
      ? providerSnapshot
      : rendererSnapshot
  }

  protected async serializePreferredRestoredTerminalBuffer(
    ptyId: string,
    opts: { scrollbackRows?: number } = {},
    wait: ProviderBufferWaitOptions = {}
  ) {
    if (!this.providerSnapshotPreferredPtys.has(ptyId)) {
      if (
        (opts.scrollbackRows ?? 0) > 0 &&
        this.headlessTerminals.get(ptyId)?.providerOwnsScrollback
      ) {
        return this.serializeProviderTerminalBuffer(ptyId, opts, wait)
      }
      return null
    }
    // Pre-attach bytes are only a suffix; older providers can fall back to the renderer.
    return (
      (await this.serializeProviderTerminalBuffer(ptyId, opts, wait)) ??
      (await this.serializeRendererTerminalBuffer(ptyId, opts))
    )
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
    wait: ProviderBufferWaitOptions = {}
  ): Promise<PtyProviderBufferSnapshot | null> {
    return (await this.awaitProviderTerminalBuffer(ptyId, opts, wait)).snapshot
  }

  /** `late` is the capture still running when the bounded wait gave up, so a caller can act once it lands. */
  protected async awaitProviderTerminalBuffer(
    ptyId: string,
    opts: PtyProviderBufferSnapshotOptions = {},
    wait: ProviderBufferWaitOptions = {}
  ): Promise<ProviderTerminalBufferWait> {
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const deep =
      wait.localWindow === true &&
      (opts.scrollbackRows ?? 0) > DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT
    // Phones and paired viewers have byte budgets that a deeper capture would blow.
    const depthLimit = deep ? Infinity : DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT
    const scrollbackRows = opts.visibleProjection
      ? 0
      : Math.max(0, Math.min(depthLimit, Math.floor(opts.scrollbackRows ?? 0)))
    const acquisitions = this.providerBufferAcquisitionsByPtyId.get(ptyId) ?? {}
    // Replay readers need ANSI even while a visible projection is pending.
    const kind =
      opts.visibleProjection && this.ptyController?.supportsVisibleProjectionSnapshot?.(ptyId)
        ? 'visible'
        : deep
          ? 'deep'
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
        opts.visibleProjection && kind === 'ansi'
          ? { scrollbackRows: 0 }
          : { ...opts, scrollbackRows: Math.min(depthLimit, opts.scrollbackRows ?? depthLimit) }
      const capture = (): Promise<PtyProviderBufferSnapshot | null> =>
        this.captureProviderTerminalBuffer(ptyId, captureOptions, generation)
      // The provider answers overlapping deep and default captures with only its live rows, so take turns.
      const other = kind === 'visible' ? undefined : acquisitions[deep ? 'ansi' : 'deep']
      const promise =
        other?.generation === generation && !other.timedOut
          ? other.promise.then(capture)
          : capture()
      acquisition = { generation, scrollbackRows, promise, timedOut: false }
      acquisitions[kind] = acquisition
      this.providerBufferAcquisitionsByPtyId.set(ptyId, acquisitions)
      void promise.finally(() => {
        if (acquisitions[kind] === acquisition) {
          delete acquisitions[kind]
          if (
            !acquisitions.ansi &&
            !acquisitions.visible &&
            !acquisitions.deep &&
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
