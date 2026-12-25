import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { PtyLivenessVerdict } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { RuntimeApi } from '../../parts/part-api'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type {
  PtyRegistrationClaim,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { refreshFloatingLiveness } from './floating-workspace-liveness'
import { PtyRecordWriter } from './pty-record-writer'
import { PtyRegistrar } from './pty-registrar'
import type { PtyRegistrationClaims } from './pty-registration-claims'
import type { PTY_REGISTRY_API, PtyRegistry, PtyRegistryDeps } from './pty-registry-contract'

export class PtyRegistryPart implements PtyRegistry, RuntimeApi<typeof PTY_REGISTRY_API> {
  private readonly writer: PtyRecordWriter
  private readonly registrar: PtyRegistrar

  constructor(private readonly deps: PtyRegistryDeps) {
    this.writer = new PtyRecordWriter(deps)
    this.registrar = new PtyRegistrar(deps, this.writer)
  }

  registerPty(...args: Parameters<PtyRegistry['registerPty']>): void {
    this.registrar.register(...args)
  }

  onPtySpawned(
    ptyId: string,
    incarnationId?: PtyIncarnationId,
    options: { awaitsRegistration?: boolean } = {}
  ): void {
    this.registrar.noteSpawned(ptyId, incarnationId, options.awaitsRegistration !== false)
  }

  recordPtyWorktree(
    ...args: Parameters<PtyRegistry['recordPtyWorktree']>
  ): RuntimePtyWorktreeRecord {
    return this.writer.record(...args)
  }

  ensurePtyRecord(ptyId: string): RuntimePtyWorktreeRecord | null {
    return this.writer.ensure(ptyId)
  }

  onPtyWorkspaceAssigned(pty: RuntimePtyWorktreeRecord): void {
    this.writer.assignWorkspace(pty)
  }

  onPtyConnectedLive(ptyId: string): void {
    this.writer.noteConnected(ptyId)
  }

  /** Lets the host refuse an early exit's process before it saves bindings or handles. */
  assertPtyRegistrationAllowed(ptyId: string, incarnationId?: PtyIncarnationId): void {
    this.deps.ptyHost.ptyRegistrationClaims.assertNotExited(ptyId, incarnationId)
  }

  beginPtyRegistration(ptyId: string, incarnationId?: PtyIncarnationId): PtyRegistrationClaim {
    return this.deps.ptyHost.ptyRegistrationClaims.begin(ptyId, incarnationId)
  }

  narrowPtyRegistration(...args: Parameters<PtyRegistrationClaims['narrow']>): boolean {
    return this.deps.ptyHost.ptyRegistrationClaims.narrow(...args)
  }

  cancelPendingPtyRegistration(...args: Parameters<PtyRegistrationClaims['cancel']>): void {
    this.deps.ptyHost.ptyRegistrationClaims.cancel(...args)
  }

  isPtyRegistrationPending(ptyId: string): boolean {
    return this.deps.ptyHost.ptyRegistrationClaims.isPending(ptyId)
  }

  /** A host restart forgets which windowless terminals a client owns, leaving a saved pane nobody lists. */
  restoreClientSessionOwnership(pty: RuntimePtyWorktreeRecord): void {
    const { window, records, tabs } = this.deps
    // A window still loading shows no leaves yet, so their absence proves nothing about its own panes.
    const windowMayShowPane = window.hasAuthoritativeWindow() && window.graphStatus !== 'ready'
    if (windowMayShowPane || records.getLeavesForPty(pty.ptyId).length > 0) {
      return
    }
    pty.runtimeSessionOwned = true
    tabs.pairedRendererTerminals.setOwned(pty.ptyId, true)
  }

  /** A handle kept after its terminal ended still answers how it ended. */
  getTerminalLivenessVerdict(handle: string): PtyLivenessVerdict | null {
    const { records, ptyHost } = this.deps
    const record = records.getLivePtyForHandle(handle)?.record ?? records.handles.get(handle)
    return record?.ptyId ? ptyHost.getPtyLivenessVerdict(record.ptyId) : null
  }

  async refreshPtyWorktreeRecordsFromController(
    resolvedWorktrees: ResolvedWorktree[],
    targetWorktreeId: string | null = null,
    deadline?: number
  ): Promise<Set<string> | null> {
    const inventory = await this.refreshRecordsWithInventory(
      resolvedWorktrees,
      targetWorktreeId,
      deadline
    )
    return inventory ? new Set(inventory.livePtyIds) : null
  }

  /** Not async: with the sidebar off, a caller waits on the listing's own promise. */
  refreshRecordsWithInventory(
    ...args: Parameters<PtyRegistry['refreshRecordsWithInventory']>
  ): ReturnType<PtyRegistry['refreshRecordsWithInventory']> {
    const { ptyHost, sidebar } = this.deps
    const readInventory = () => ptyHost.readControllerInventory(...args)
    return sidebar.sidebarFacts
      ? sidebar.sidebarFacts.workspaceActivity.aroundInventory(readInventory)
      : readInventory()
  }

  refreshFloatingWorkspacePtyLiveness(): Set<string> | null {
    return refreshFloatingLiveness(this.deps, this.writer)
  }
}
