import type { TerminalOscLinkRange } from '../../../../shared/terminal/links/terminal-osc-link-ranges'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { ProviderTerminalBuffers } from './provider-terminal-buffers'
import type { HeadlessTerminalBuffer } from './headless-terminal-snapshots'
import type { RuntimeTerminalBufferSnapshot } from '../records/runtime-terminal-state-records'

export type TerminalBufferSelectionHost = {
  getController(): RuntimePtyController | null
  prefersProvider(ptyId: string): boolean
  providerOwnsScrollback(ptyId: string): boolean
  serializeHeadless(
    ptyId: string,
    opts: { scrollbackRows?: number; includeEmpty?: boolean }
  ): Promise<HeadlessTerminalBuffer | null>
  getCwd(ptyId: string): string | undefined
  preferTrackedLastTitle<T extends { lastTitle?: string }>(ptyId: string, snapshot: T): T
}

/** Serializes a terminal from whichever of main's model, the renderer and the provider holds it. */
export class TerminalBufferSelection {
  constructor(
    private readonly host: TerminalBufferSelectionHost,
    private readonly providerBuffers: ProviderTerminalBuffers
  ) {}

  async serialize(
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
    const restoredSnapshot = await this.serializePreferredRestored(ptyId, opts)
    if (restoredSnapshot) {
      return restoredSnapshot
    }
    const headlessSnapshot = await this.host.serializeHeadless(ptyId, opts)
    if (headlessSnapshot) {
      return headlessSnapshot
    }

    const rendererSnapshot = await this.serializeRenderer(ptyId, opts)
    if (!rendererSnapshot) {
      return this.providerBuffers.serialize(ptyId, opts)
    }
    if (rendererSnapshot.data.length > 0) {
      return rendererSnapshot
    }
    // Why: parked desktop panes register serializers before their xterm has
    // hydrated. Treat that empty shell as provisional so retained provider
    // history can restore mobile without forcing the desktop pane to mount.
    const providerSnapshot = await this.providerBuffers.serialize(ptyId, opts)
    return providerSnapshot &&
      (providerSnapshot.data.length > 0 || Boolean(providerSnapshot.scrollbackAnsi))
      ? providerSnapshot
      : rendererSnapshot
  }

  async serializeHiddenOutputRecovery(
    ptyId: string,
    opts: { scrollbackRows?: number } = {}
  ): Promise<
    (RuntimeTerminalBufferSnapshot & { terminalOwner?: 'shell'; hostCopyLate?: true }) | null
  > {
    const restoredSnapshot = await this.serializePreferredRestored(ptyId, opts)
    if (restoredSnapshot) {
      // A provider that can never answer is not late: asking again would not help.
      return 'source' in restoredSnapshot &&
        restoredSnapshot.source === 'renderer' &&
        this.host.getController()?.canProvideAuthoritativeBufferSnapshot?.(ptyId) === true
        ? { ...restoredSnapshot, hostCopyLate: true }
        : restoredSnapshot
    }
    const headlessSnapshot = await this.host.serializeHeadless(ptyId, {
      ...opts,
      includeEmpty: true
    })
    if (headlessSnapshot) {
      return headlessSnapshot
    }
    // Before headless state exists, use the mounted xterm for desktop recovery instead of falsely reporting no snapshot.
    const rendererSnapshot = await this.serializeRenderer(ptyId, opts)
    return rendererSnapshot ?? this.providerBuffers.serialize(ptyId, opts)
  }

  /** The provider's buffer where main's model holds only part of the terminal; null where it does not. */
  async serializePreferredRestored(ptyId: string, opts: { scrollbackRows?: number } = {}) {
    if (!this.host.prefersProvider(ptyId)) {
      if ((opts.scrollbackRows ?? 0) > 0 && this.host.providerOwnsScrollback(ptyId)) {
        return this.providerBuffers.serialize(ptyId, opts)
      }
      return null
    }
    // Pre-attach bytes are only a suffix; older providers can fall back to the renderer.
    return (
      (await this.providerBuffers.serialize(ptyId, opts)) ??
      (await this.serializeRenderer(ptyId, opts))
    )
  }

  async serializeRenderer(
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
    if (this.host.getController()?.hasRendererSerializer?.(ptyId) === false) {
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
      rendererSnapshot = await (this.host.getController()?.serializeBuffer?.(ptyId, {
        scrollbackRows: opts.scrollbackRows
      }) ?? Promise.resolve(null))
    } catch {
      // Why: terminal snapshots should not depend on a mounted renderer pane.
      // If renderer serialization races reload/unmount, callers can still use
      // their existing null fallback paths.
    }
    return rendererSnapshot
      ? this.host.preferTrackedLastTitle(ptyId, {
          ...rendererSnapshot,
          cwd: rendererSnapshot.cwd ?? this.host.getCwd(ptyId),
          source: 'renderer' as const,
          ...(rendererSnapshot.pendingEscapeTailAnsi
            ? { pendingEscapeTailAnsi: rendererSnapshot.pendingEscapeTailAnsi }
            : {})
        })
      : null
  }
}
