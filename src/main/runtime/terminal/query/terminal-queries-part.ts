import type {
  TerminalCodexAccount,
  TerminalProcessInspection
} from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import type {
  RuntimeTerminalListResult,
  RuntimeTerminalRead,
  RuntimeTerminalResolvePane,
  RuntimeTerminalShow
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeKittyFileReader } from '../../files/paths/runtime-kitty-file-reader'
import type { LocalTerminalCensus } from '../../session-tabs/inventory/local-terminal-census'
import type { RestoredTerminalPlacement } from '../../workspaces/persisted-surfaces/restored-terminal-placement'
import type { LiveTerminalPlacement } from '../adoption/unshown-live-terminal-placement'
import { readHandlePtyId } from '../input/terminal-send-target'
import type { ActiveTerminalLookup } from '../focus/active-terminal-lookup'
import type { TerminalFocus } from '../focus/terminal-focus'
import type { RuntimeProviderSnapshotReadOptions } from '../output/provider-snapshot-read-options'
import type { RuntimeClientScrollback } from '../output/runtime-client-scrollback'
import type { TerminalPaneRecovery } from '../recovery/terminal-pane-recovery'
import type { RestoredHandlePanes } from '../surface/restored-handle-panes'
import type { TerminalNames } from '../title/terminal-names'
import {
  inspectTerminalProcess,
  readTerminalCodexAccount,
  type TerminalInspectionOptions
} from './inspect-terminal-process'
import { resolveTerminalPane } from './resolve-terminal-pane'
import { showTerminal } from './show-terminal'
import { DEFAULT_TERMINAL_LIST_LIMIT } from './terminal-list-limit'
import type { TerminalQueries, TerminalQueriesDeps } from './terminal-queries-contract'
import { createTerminalQueryControls, type TerminalQueryControls } from './terminal-query-controls'
import { TerminalSummaries } from './terminal-summaries'

export class TerminalQueriesPart implements TerminalQueries {
  readonly restoredTerminals: RestoredTerminalPlacement
  readonly restoredHandlePanes: RestoredHandlePanes
  readonly terminalFocus: TerminalFocus
  readonly terminalPaneRecovery: TerminalPaneRecovery
  readonly clientScrollback: RuntimeClientScrollback
  readonly kittyFiles: RuntimeKittyFileReader

  private readonly summaries: TerminalSummaries
  private readonly controls: TerminalQueryControls

  constructor(private readonly deps: TerminalQueriesDeps) {
    this.summaries = new TerminalSummaries(deps)
    this.controls = createTerminalQueryControls(deps, this.summaries)
    this.restoredTerminals = this.controls.restoredTerminals
    this.restoredHandlePanes = this.controls.restoredHandlePanes
    this.terminalFocus = this.controls.terminalFocus
    this.terminalPaneRecovery = this.controls.terminalPaneRecovery
    this.clientScrollback = this.controls.clientScrollback
    this.kittyFiles = this.controls.kittyFiles
  }

  async listTerminals(
    worktreeSelector?: string,
    limit = DEFAULT_TERMINAL_LIST_LIMIT,
    opts: {
      handles?: readonly string[]
      requireFreshPtyLiveness?: boolean
      includeVisualLayouts?: boolean
      takes?: (filedIn: string) => boolean
      alternateScreenGridPreviews?: boolean
    } = {}
  ): Promise<RuntimeTerminalListResult> {
    return this.controls.terminalList.list(worktreeSelector, limit, opts)
  }

  showTerminal(handle: string): Promise<RuntimeTerminalShow> {
    return showTerminal(this.deps, this.summaries, handle)
  }

  readTerminal(
    handle: string,
    opts: { cursor?: number; limit?: number; screen?: boolean; waitForAttach?: boolean } = {},
    providerSnapshot: RuntimeProviderSnapshotReadOptions = {}
  ): Promise<RuntimeTerminalRead> {
    const { records, ptyHost } = this.deps
    const ptyId = opts.waitForAttach && !opts.screen ? readHandlePtyId(records, handle) : null
    if (ptyId) {
      // A cursor issued against early output would repeat those lines once their prefix arrives.
      ptyHost.mainDaemonAttachments.ensure(ptyId)
      const pending = ptyHost.mainDaemonAttachments.pending(ptyId)
      if (pending) {
        return pending.then(() => this.controls.terminalReads.read(handle, opts, providerSnapshot))
      }
    }
    return this.controls.terminalReads.read(handle, opts, providerSnapshot)
  }

  inspectTerminalProcess(
    handle: string,
    options?: TerminalInspectionOptions
  ): Promise<TerminalProcessInspection> {
    return inspectTerminalProcess(this.deps, handle, options)
  }

  readTerminalCodexAccount(
    handle: string,
    inspectedProcess: string | null
  ): Promise<TerminalCodexAccount | null> {
    return readTerminalCodexAccount(this.deps, handle, inspectedProcess)
  }

  resolveTerminalPane(paneKey: string, expectedWorktreeId?: string): RuntimeTerminalResolvePane {
    return resolveTerminalPane(this.deps, paneKey, expectedWorktreeId)
  }

  resolveActiveTerminal(
    ...args: Parameters<ActiveTerminalLookup['resolve']>
  ): ReturnType<ActiveTerminalLookup['resolve']> {
    return this.controls.activeTerminal.resolve(...args)
  }

  async resolveTerminalCwd(handle: string): Promise<string | null> {
    const { records, ptyHost } = this.deps
    const ptyId = records.resolveLeafForHandle(handle)?.ptyId
    if (!ptyId) {
      return null
    }
    const tracked = records.terminalCwds.cwdOf(ptyId)
    if (tracked) {
      return tracked
    }
    try {
      const cwd = await ptyHost.ptyController?.getCwd?.(ptyId)
      return cwd && cwd.trim().length > 0 ? cwd : null
    } catch {
      return null
    }
  }

  resolveTerminalFileUriHostname(handle: string): string | null {
    const { records } = this.deps
    const ptyId = records.resolveLeafForHandle(handle)?.ptyId
    return ptyId ? (records.terminalCwds.fileUriHostnameOf(ptyId) ?? null) : null
  }

  renameTerminal(
    ...args: Parameters<TerminalNames['rename']>
  ): ReturnType<TerminalNames['rename']> {
    return this.controls.terminalNames.rename(...args)
  }

  setPaneTitle(
    ...args: Parameters<TerminalNames['setPaneTitle']>
  ): ReturnType<TerminalNames['setPaneTitle']> {
    return this.controls.terminalNames.setPaneTitle(...args)
  }

  refreshAuthoritativeTerminalInventory(): ReturnType<LocalTerminalCensus['refresh']> {
    return this.controls.localTerminalCensus.refresh()
  }

  placeUnshownLiveTerminals(worktreeId?: string): Promise<LiveTerminalPlacement> {
    return this.restoredTerminals.place(worktreeId)
  }

  placeUnshownLiveTerminalsOf(worktreeSelector: string): Promise<void> {
    return this.restoredTerminals.placeOf(worktreeSelector)
  }
}
