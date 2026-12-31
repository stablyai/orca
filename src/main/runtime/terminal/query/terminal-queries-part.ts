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
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { RuntimeKittyFileReader } from '../../files/paths/runtime-kitty-file-reader'
import type { LocalTerminalCensus } from '../../session-tabs/inventory/local-terminal-census'
import type { RestoredTerminalPlacement } from '../../workspaces/persisted-surfaces/restored-terminal-placement'
import type { LiveTerminalPlacement } from '../adoption/unshown-live-terminal-placement'
import { readHandlePtyId } from '../input/terminal-send-target'
import type { ActiveTerminalLookup } from '../focus/active-terminal-lookup'
import type { TerminalFocus } from '../focus/terminal-focus'
import type { RuntimeProviderSnapshotReadOptions } from '../output/provider-snapshot-read-options'
import { VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS } from '../output/provider-snapshot-budget'
import type { RuntimeClientScrollback } from '../output/runtime-client-scrollback'
import {
  numberLinesAfterSavedText,
  UNJOINED_LINES_START
} from '../output/tail/terminal-tail-restore-seed'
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

  async readTerminal(
    handle: string,
    opts: { cursor?: number; limit?: number; screen?: boolean } = {},
    providerSnapshot: RuntimeProviderSnapshotReadOptions = {}
  ): Promise<RuntimeTerminalRead> {
    const { records, output, ptyHost } = this.deps
    const ptyId = readHandlePtyId(records, handle)
    const attach = ptyId && output.firstAttachOf(ptyId)
    // The backend still answers for a terminal that has printed nothing here.
    if (attach && !opts.screen && !ptyHost.isKnownUnattachedLocalDaemonPty(ptyId)) {
      await withTimeout(attach, VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS, undefined)
    }
    const unjoined =
      ptyId && (output.firstAttachOf(ptyId) ?? ptyHost.isKnownUnattachedLocalDaemonPty(ptyId))
    if (unjoined) {
      const pty = records.ptysById.get(ptyId)
      numberLinesAfterSavedText([...(pty ? [pty] : []), ...records.getLeavesForPty(ptyId)])
    }
    const read = await this.controls.terminalReads.read(handle, opts, providerSnapshot)
    if (!unjoined) {
      return read
    }
    // The saved text is still to come, so a reader that has seen nothing stays at the start.
    const unread =
      read.tail.length === 0 &&
      (opts.cursor ?? 0) < UNJOINED_LINES_START &&
      read.latestCursor === String(UNJOINED_LINES_START)
    return { ...read, oldestCursor: '0', ...(unread ? { nextCursor: '0' } : {}) }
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
