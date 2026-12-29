import { TerminalHandleStaleError } from '../terminal-write-error'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import { resolveStructuredWorkerAuthority } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { structuredWorkerTerminalRefusal } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-terminal-refusal'
import type { SleptLeafHandles } from '../../session-graph/slept-leaf-handles'
import type { TerminalHandleRecord } from '../identity/terminal-handle-records'
import type { TerminalHandles } from '../identity/terminal-handles'
import { resolveTerminalIdentityFromProbes } from '../identity/terminal-identity-probe'
import type { TerminalIdentitySource } from '../identity/terminal-identity-source'
import { isLaunchStarting } from '../launch/launch-evidence'
import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import type { PaneTerminals } from './pane-terminals'
import { runtimeLeafKey } from './runtime-leaf-record-projection'
import type { RuntimeLeafRecord, RuntimePtyWorktreeRecord } from './runtime-terminal-state-records'
import type { TerminalRecordsDeps } from './terminal-records-contract'

type NamedPty = { record: TerminalHandleRecord; pty: RuntimePtyWorktreeRecord }

/** The terminal a handle names: a process, the window pane showing one, or a pane whose process it outlived. */
export class NamedTerminals {
  constructor(
    private readonly deps: Pick<TerminalRecordsDeps, 'window' | 'host' | 'orchestration'>,
    private readonly identity: TerminalIdentitySource,
    private readonly terminalHandles: TerminalHandles,
    private readonly sleptLeafHandles: SleptLeafHandles,
    private readonly panes: PaneTerminals,
    private readonly leavesOf: (ptyId: string) => readonly RuntimeLeafRecord[]
  ) {}

  livePty(handle: string, context?: TerminalIdentityReadContext): NamedPty | null {
    const record = this.identity.handles.get(handle) ?? this.restoreClearedRecord(handle, context)
    if (
      !record ||
      record.runtimeId !== this.deps.host.runtimeId ||
      !(record.tabId.startsWith('pty:') || this.isMainPaneOwnHandle(handle, record, context))
    ) {
      return null
    }
    const pty = record.ptyId ? this.identity.ptys.get(record.ptyId) : undefined
    if (!pty || pty.ptyId !== record.ptyId) {
      return null
    }
    // Why: renderer adoption can race with CLI reads; keep ptyId → handle populated so summaries don't mint a second handle for the same terminal.
    this.terminalHandles.bindPty(pty.ptyId, handle)
    context?.changedReverseBinding(pty.ptyId)
    return { record, pty }
  }

  /** The window pane a handle names; throws while the graph is not ready and once the handle is stale. */
  liveLeaf(handle: string): { record: TerminalHandleRecord; leaf: RuntimeLeafRecord } {
    const { window, host, orchestration } = this.deps
    window.graphAuthority.assertReady()
    const record = this.identity.handles.get(handle)
    if (!record || record.runtimeId !== host.runtimeId) {
      // Structured workers are live sessions without terminals; read paths answer before this refusal, and stale-handle errors would send callers hunting nonexistent remints.
      throw structuredWorkerTerminalRefusal(handle, orchestration.openedDb)
    }
    if (record.rendererGraphEpoch !== window.rendererGraphEpoch) {
      throw new TerminalHandleStaleError('terminal_handle_stale')
    }
    const leaf = this.identity.leaves.get(runtimeLeafKey(record.tabId, record.leafId))
    if (
      !leaf ||
      ((leaf.ptyId !== record.ptyId || leaf.ptyGeneration !== record.ptyGeneration) &&
        !this.sleptLeafHandles.isSleptBinding(handle, leaf) &&
        !(leaf.ptyId === null && record.ptyId !== null))
    ) {
      throw new TerminalHandleStaleError('terminal_handle_stale')
    }
    return { record, leaf }
  }

  /** Its runtime PTY, the PTY its retained handle was issued for, or the PTY its window pane shows. */
  pty(handle: string): RuntimePtyWorktreeRecord {
    const pty =
      this.livePty(handle)?.pty ??
      this.retainedPty(handle) ??
      this.identity.ptys.get(this.liveLeaf(handle).leaf.ptyId ?? '')
    if (!pty) {
      throw new TerminalHandleStaleError('terminal_handle_stale')
    }
    return pty
  }

  ptyId(handle: string): string | null {
    try {
      return this.pty(handle).ptyId
    } catch (error) {
      if (error instanceof Error && error.message === 'runtime_unavailable') {
        throw error
      }
      return null
    }
  }

  retainedPty(handle: string): RuntimePtyWorktreeRecord | undefined {
    const pty = this.ptyIssuedTo(handle)
    // Once no pane shows it, the alias only answers exit waits (exitWaitPty).
    return pty && this.leavesOf(pty.ptyId).length > 0 ? pty : undefined
  }

  exitWaitPty(handle: string): RuntimePtyWorktreeRecord {
    try {
      return this.pty(handle)
    } catch (error) {
      const pty = this.ptyIssuedTo(handle)
      if (!pty) {
        throw error
      }
      return pty
    }
  }

  assertNamesPty(handle: string, expectedPtyId: string): void {
    if (this.pty(handle).ptyId !== expectedPtyId) {
      throw new TerminalHandleStaleError('terminal_handle_stale')
    }
  }

  isLaunchStarting(handle: string, agent: TuiAgent): boolean {
    try {
      return isLaunchStarting(this.pty(handle), agent)
    } catch {
      return false
    }
  }

  /** Read-only live-agent identity in either lane, without terminal.show's writable-looking pane payload. */
  identityOf(handle: string): { handle: string; live: boolean } {
    return resolveTerminalIdentityFromProbes(handle, {
      isLiveStructuredWorker: () =>
        Boolean(resolveStructuredWorkerAuthority(handle, this.deps.orchestration.openedDb)),
      hasLivePty: () => Boolean(this.livePty(handle)),
      assertLiveLeaf: () => void this.liveLeaf(handle)
    })
  }

  // A graph reload clears window handle records, but a runtime-owned handle stays its caller's control identity.
  private restoreClearedRecord(
    handle: string,
    context?: TerminalIdentityReadContext
  ): TerminalHandleRecord | undefined {
    const ptyId = context
      ? context.reversePtyIds(handle)[0]
      : this.identity.firstReversePtyId(handle)
    const pty = ptyId ? this.identity.ptys.get(ptyId) : undefined
    if (!pty) {
      return undefined
    }
    this.terminalHandles.issuePty(pty, context)
    return this.identity.handles.get(handle)
  }

  /** Main-owned panes adopt the terminal's original handle; own-handle checks fence epochs because replacement incarnations drop that handle. */
  private isMainPaneOwnHandle(
    handle: string,
    record: TerminalHandleRecord,
    context?: TerminalIdentityReadContext
  ): boolean {
    if (
      !record.ptyId ||
      !isTerminalLeafId(record.leafId) ||
      !isValidTerminalTabId(record.tabId) ||
      this.identity.reverse.get(record.ptyId) !== handle
    ) {
      return false
    }
    const pty = this.identity.ptys.get(record.ptyId)
    return this.panes.keyOf(pty, context) === makePaneKey(record.tabId, record.leafId)
  }

  /** The PTY a pane issued this handle for, while it is still the same process. */
  private ptyIssuedTo(handle: string): RuntimePtyWorktreeRecord | undefined {
    const ptyId = this.identity.firstIncarnationPtyId(handle)
    const issued = ptyId === undefined ? undefined : this.identity.incarnations.get(ptyId)
    const pty = ptyId ? this.identity.ptys.get(ptyId) : undefined
    return issued?.incarnationId && pty?.incarnationId === issued.incarnationId ? pty : undefined
  }
}
