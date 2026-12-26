import { cloneAgentSessionOwnerBinding } from '#shared/agent-session/lifecycle/leases/claimed-agent-pty-owner-snapshot'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { advertisedUrlWatcher } from '../../../ports/advertised-url-watcher'
import { scopedCrewChange } from '../../orchestration/crew/crew-changes'
import { filedWorkspaceOf } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { maxTimestamp } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { mainPaneRecordFacts, noteMainPaneRecordChange } from '../surface/main-pane-record-change'
import { withoutPaneClaim } from '../surface/main-terminal-surfaces'
import { newPtyRecord, type ObservedPtyState } from './new-pty-record'
import type { PtyRegistry, PtyRegistryDeps } from './pty-registry-contract'

type PtyRecordWriterDeps = Pick<
  PtyRegistryDeps,
  'window' | 'host' | 'orchestration' | 'records' | 'catalog' | 'ptyHost' | 'agents' | 'restarts'
>

/** Writes what a spawn, inventory or restore saw of a terminal into its record. */
export class PtyRecordWriter {
  constructor(private readonly deps: PtyRecordWriterDeps) {}

  record(
    ...[ptyId, claimedWorktreeId, claimed]: Parameters<PtyRegistry['recordPtyWorktree']>
  ): RuntimePtyWorktreeRecord {
    // Main's layout is the one answer to a terminal's pane, so no claim is copied.
    const state = withoutPaneClaim(claimed ?? {})
    const worktreeId = filedWorkspaceOf(ptyId, claimedWorktreeId) ?? claimedWorktreeId
    const pty = this.deps.records.ptysById.get(ptyId)
    return pty ? this.update(pty, worktreeId, state) : this.create(ptyId, worktreeId, state)
  }

  /** The record, made from the workspace a daemon id names, so phones list it across window reloads. */
  ensure(ptyId: string): RuntimePtyWorktreeRecord | null {
    const existing = this.deps.records.ptysById.get(ptyId)
    if (existing) {
      return existing
    }
    const worktreeId = filedWorkspaceOf(ptyId)
    return worktreeId ? this.record(ptyId, worktreeId) : null
  }

  assignWorkspace(pty: RuntimePtyWorktreeRecord): void {
    const { catalog, records, restarts } = this.deps
    // A headless chat watchdog hydrates the tab list of each workspace a terminal lands in.
    restarts.notePtyWorkspaceAssigned(pty)
    const { windowOwnership } = this.deps.window
    const workspace = catalog.resolveWorkspaceIdentity(pty.worktreeId, {
      connectionId: pty.connectionId
    })
    if (windowOwnership.workspaceOfPty(pty.ptyId) === workspace) {
      return
    }
    // Only a split workspace needs the tab; the lookup stays off every other spawn.
    const isSplit = windowOwnership.groups.isSplitWorkspace(workspace)
    const tabId = isSplit ? records.paneOfPty(pty).tabId : null
    windowOwnership.bindPty(pty.ptyId, workspace, tabId ?? undefined)
  }

  noteConnected(ptyId: string): void {
    this.deps.records.paneStarts.clearSleepingBoundTo(ptyId, this.deps.host.store)
  }

  /** A reused id's new process must not settle exit waits with the old process's code. */
  clearExitEvidence(pty: RuntimePtyWorktreeRecord): void {
    pty.lastExitCode = null
    pty.lastExitCause = null
    for (const leaf of this.deps.records.getLeavesForPty(pty.ptyId)) {
      leaf.lastExitCode = null
      leaf.lastExitCause = null
    }
  }

  private create(
    ptyId: string,
    worktreeId: string,
    state: ObservedPtyState
  ): RuntimePtyWorktreeRecord {
    const { host, records, ptyHost, agents } = this.deps
    const titleObservedAt = state.title ? records.nextTitleObservationSequence() : null
    const connectionId = state.connectionId ?? parseAppSshPtyId(ptyId)?.connectionId ?? null
    const wslDistro = connectionId === null ? this.wslDistroOfNew(ptyId, worktreeId, state) : null
    const observed = newPtyRecord(
      { ptyId, worktreeId, connectionId, wslDistro },
      state,
      titleObservedAt
    )
    if (state.title) {
      agents.setPtyManagementTitleFromObservedTitle(observed, state.title, titleObservedAt ?? 0)
    }
    const pty = records.terminalIdentity.createPty(observed)
    if (wslDistro) {
      ptyHost.setWslDistro(ptyId, wslDistro)
    } else if (connectionId !== null) {
      // A restored SSH id can collide with a local one's distro; the connection decides before bytes parse.
      ptyHost.forgetWslDistro(ptyId)
    }
    // Restored and discovered terminals are never registered, so their URLs are watched from here.
    advertisedUrlWatcher.bindPty(ptyId, worktreeId, pty.connectionId)
    this.assignWorkspace(pty)
    if (pty.connected) {
      this.noteConnected(ptyId)
    }
    noteMainPaneRecordChange(host.service, undefined, pty)
    return pty
  }

  private wslDistroOfNew(
    ptyId: string,
    worktreeId: string,
    state: ObservedPtyState
  ): string | null {
    const known = state.wslDistro ?? this.deps.ptyHost.wslDistroOf(ptyId)
    if (known !== undefined || process.platform !== 'win32') {
      return known ?? null
    }
    const path = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
    return (path ? parseWslUncPath(path)?.distro : undefined) ?? null
  }

  private update(
    pty: RuntimePtyWorktreeRecord,
    worktreeId: string,
    state: ObservedPtyState
  ): RuntimePtyWorktreeRecord {
    const { host, orchestration } = this.deps
    const { ptyId, title: previousTitle } = pty
    const prior = mainPaneRecordFacts(pty)
    this.updateHome(pty, worktreeId, state)
    this.updateProcess(pty, state)
    this.updateShown(pty, state)
    advertisedUrlWatcher.bindPty(ptyId, worktreeId, pty.connectionId)
    if (!prior?.connected && pty.connected) {
      this.noteConnected(ptyId)
    }
    noteMainPaneRecordChange(host.service, prior, pty)
    if (previousTitle !== pty.title) {
      // Agent CLIs retitle about once a second; only a crew showing this pane rereads names.
      orchestration.crewChanges.notify(
        pty.paneKey
          ? scopedCrewChange(['names'], { paneKeys: new Set([pty.paneKey]) })
          : new Set(['names'])
      )
    }
    return pty
  }

  /** The workspace and connection, and the process the id now names. */
  private updateHome(
    pty: RuntimePtyWorktreeRecord,
    worktreeId: string,
    state: ObservedPtyState
  ): void {
    const { records, ptyHost } = this.deps
    const { worktreeId: previousWorktreeId, connectionId: previousConnectionId } = pty
    records.terminalIdentity.setPtyWorktree(pty, worktreeId, state.worktreeInferredFromCwd === true)
    if (state.incarnationId !== undefined) {
      this.updateIncarnation(pty, state.incarnationId)
    }
    if (state.agentSessionOwners !== undefined) {
      pty.agentSessionOwners = state.agentSessionOwners.map(cloneAgentSessionOwnerBinding)
    }
    if (state.connectionId !== undefined) {
      records.terminalIdentity.setPtyConnectionId(pty, state.connectionId)
      if (state.connectionId !== null) {
        records.terminalIdentity.setPtyWslDistro(pty, null)
        ptyHost.forgetWslDistro(pty.ptyId)
      }
    }
    if (pty.worktreeId !== previousWorktreeId || pty.connectionId !== previousConnectionId) {
      this.assignWorkspace(pty)
    }
  }

  private updateIncarnation(pty: RuntimePtyWorktreeRecord, incarnationId: string | null): void {
    const { terminalIdentity, terminalHandleRetirement, terminalWaiters } = this.deps.records
    const { ptyId, incarnationId: previous } = pty
    if (previous !== null && incarnationId !== previous) {
      pty.agentSessionOwners = []
    }
    if (incarnationId && incarnationId !== previous) {
      pty.lastExitCode = null
      pty.lastExitCause = null
      if (previous) {
        terminalHandleRetirement.retireIncarnation(ptyId)
        terminalWaiters.rejectPty(ptyId, 'terminal_handle_stale')
        this.clearExitEvidence(pty)
      }
    }
    terminalIdentity.setPtyIncarnationId(pty, incarnationId)
  }

  private updateProcess(pty: RuntimePtyWorktreeRecord, state: ObservedPtyState): void {
    const { terminalIdentity } = this.deps.records
    if (state.runtimeSessionOwned !== undefined) {
      pty.runtimeSessionOwned = state.runtimeSessionOwned
    }
    if (state.isWsl !== undefined) {
      terminalIdentity.setPtyIsWsl(pty, state.isWsl)
    }
    if (state.wslDistro !== undefined) {
      terminalIdentity.setPtyWslDistro(pty, state.wslDistro)
      if (state.wslDistro) {
        this.deps.ptyHost.setWslDistro(pty.ptyId, state.wslDistro)
      } else {
        this.deps.ptyHost.forgetWslDistro(pty.ptyId)
      }
    }
    if (state.spawnPaneKey !== undefined) {
      pty.spawnPaneKey = state.spawnPaneKey
    }
    if (state.connected !== undefined) {
      terminalIdentity.setPtyConnected(pty, state.connected)
      pty.disconnectedAt = state.connected ? null : (pty.disconnectedAt ?? Date.now())
    }
  }

  private updateShown(pty: RuntimePtyWorktreeRecord, state: ObservedPtyState): void {
    if (state.lastOutputAt !== undefined) {
      pty.lastOutputAt = maxTimestamp(pty.lastOutputAt, state.lastOutputAt)
    }
    if (state.preview) {
      pty.tailPreview = state.preview
    }
    // Only a changed title is dated: a sweep that repeats one is no new word from the shell.
    if (state.title && state.title !== pty.title) {
      const observedAt = this.deps.records.nextTitleObservationSequence()
      pty.title = state.title
      pty.titleUpdatedAt = observedAt
      pty.titleObservedAtEpochMs = Date.now()
      this.deps.agents.setPtyManagementTitleFromObservedTitle(pty, state.title, observedAt)
    }
  }
}
