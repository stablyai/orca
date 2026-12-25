import { scopedCrewChange } from '../../orchestration/crew/crew-changes'
import { OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree } from '../launch/terminal-workspace-scope'
import {
  awaitReattachedTerminalPaint,
  vouchTerminalSpawn
} from '../input/terminal-command-paint-record'
import { getPtyExecutionHost } from '../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { cloneAgentSessionOwnerBinding } from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner-snapshot'
import { advertisedUrlWatcher } from '../../../ports/advertised-url-watcher'
import { maxTimestamp } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { RuntimeSyncedLeaf } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { filedWorkspaceOf } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { mainDecidesLeafLiveness, withoutPaneClaim } from '../surface/main-terminal-surfaces'
import { mainPaneRecordFacts, noteMainPaneRecordChange } from '../surface/main-pane-record-change'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import { followExportedPaneKeys } from './exported-pane-key-follow'

export abstract class OrcaRuntimeWithRecordPtyWorktree extends OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree {
  /** A pane main owns is no proof its terminal runs: its record decides. */
  protected mainDecidesLiveness(worktreeId: string): boolean {
    return mainDecidesLeafLiveness(this, worktreeId)
  }

  /** An inventory's connection verdict; main's panes that bind the terminal re-compose. */
  protected setPtyConnected(pty: RuntimePtyWorktreeRecord, connected: boolean): void {
    const prior = mainPaneRecordFacts(pty)
    this.terminalIdentity.setPtyConnected(pty, connected)
    pty.disconnectedAt = connected ? null : (pty.disconnectedAt ?? Date.now())
    if (!prior?.connected && connected) {
      this.onPtyConnectedLive(pty.ptyId)
    }

    noteMainPaneRecordChange(this, prior, pty)
  }

  protected abstract nextTitleObservationSequence(): number

  protected abstract setPtyManagementTitleFromObservedTitle(
    pty: RuntimePtyWorktreeRecord,
    title: string | null | undefined,
    observedAt: number
  ): void

  protected abstract invalidatePtyIncarnationHandle(ptyId: string): void

  /** Invoked only when a PTY is created or its worktree/connection changes (off the output hot path). */
  protected onPtyWorkspaceAssigned(_pty: RuntimePtyWorktreeRecord): void {}

  /** Date changed inventory titles once so reconciliation cannot masquerade as new shell evidence. */
  protected recordPtyWorktree(
    ptyId: string,
    worktreeId: string,
    state: Partial<
      Pick<
        RuntimePtyWorktreeRecord,
        | 'connected'
        | 'lastOutputAt'
        | 'tabId'
        | 'paneKey'
        | 'spawnPaneKey'
        | 'surfaceRecordedAtGraphSequence'
        | 'title'
        | 'connectionId'
        | 'runtimeSessionOwned'
        | 'isWsl'
        | 'wslDistro'
        | 'incarnationId'
        | 'agentSessionOwners'
        | 'worktreeInferredFromCwd'
      > & { preview: string }
    > = {}
  ): RuntimePtyWorktreeRecord {
    // Main's layout is the one answer to a terminal's pane, so no claim is copied.
    const prior = mainPaneRecordFacts(this.ptysById.get(ptyId))

    state = withoutPaneClaim(state)

    worktreeId = filedWorkspaceOf(ptyId, worktreeId) ?? worktreeId
    let pty = this.ptysById.get(ptyId)
    const previousTitle = pty?.title
    if (!pty) {
      const titleObservedAt = state.title ? this.nextTitleObservationSequence() : null
      const connectionId = state.connectionId ?? parseAppSshPtyId(ptyId)?.connectionId ?? null
      const worktreePath = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
      const fallbackWslDistro =
        process.platform === 'win32' && connectionId === null && worktreePath
          ? parseWslUncPath(worktreePath)?.distro
          : undefined
      const wslDistro =
        connectionId === null
          ? (state.wslDistro ?? this.wslDistroByPtyId.get(ptyId) ?? fallbackWslDistro ?? null)
          : null
      pty = {
        ptyId,
        incarnationId: state.incarnationId ?? null,
        worktreeId,
        ...(state.worktreeInferredFromCwd ? { worktreeInferredFromCwd: true } : {}),
        connectionId,
        runtimeSessionOwned: state.runtimeSessionOwned ?? false,
        isWsl: state.isWsl ?? null,
        wslDistro,

        ...(state.spawnPaneKey ? { spawnPaneKey: state.spawnPaneKey } : {}),
        launchConfig: null,
        launchToken: null,
        launchIncarnationId: null,
        launchAgent: null,
        launchCommandAgent: null,
        agentSessionOwners: (state.agentSessionOwners ?? []).map(cloneAgentSessionOwnerBinding),
        foregroundAgent: null,
        connected: state.connected ?? true,
        disconnectedAt: state.connected === false ? Date.now() : null,
        lastExitCode: null,
        lastExitCause: null,
        lastAgentStatus: null,
        lastAgentStatusObservedLive: false,
        lastAgentStatusStartedAtEpochMs: null,
        lastAgentStatusRichInvalidatedAtEpochMs: null,
        lastOscTitle: null,
        lastOscTitleAt: null,
        lastOscTitleEpochMs: null,
        managementTitle: null,
        managementTitleAt: null,
        controllerTitle: null,
        title: state.title || null,
        titleUpdatedAt: titleObservedAt,
        titleObservedAtEpochMs: titleObservedAt !== null ? Date.now() : null,
        lastOutputAt: state.lastOutputAt ?? null,
        tailBuffer: EMPTY_TAIL_LINE_RING,
        tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
        tailTranscriptChars: 0,
        tailPartialLine: '',
        tailPendingAnsi: '',
        tailRedrawCursor: null,
        tailTruncated: false,
        tailLinesTotal: 0,
        tailPreview: state.preview ?? '',
        waitBlockedAt: null
      }
      if (state.title) {
        this.setPtyManagementTitleFromObservedTitle(pty, state.title, titleObservedAt ?? 0)
      }
      this.settlePrunedRemoteScreen(pty)
      pty = this.terminalIdentity.createPty(pty)
      if (wslDistro) {
        this.wslDistroByPtyId.set(ptyId, wslDistro)
      } else if (connectionId !== null) {
        // Restored SSH ids can collide with local parser state; establish connection ownership before parsing bytes.
        this.wslDistroByPtyId.delete(ptyId)
      }
      // Restored/discovered PTYs bypass registerPty, so bind URL enrichment here.
      advertisedUrlWatcher.bindPty(ptyId, worktreeId, pty.connectionId)
      this.onPtyWorkspaceAssigned(pty)
      if (pty.connected) {
        this.onPtyConnectedLive(ptyId)
      }
      if (prior !== null) {
        noteMainPaneRecordChange(this, prior, pty)
      }
      return pty
    }

    const { worktreeId: previousWorktreeId, connectionId: previousConnectionId } = pty
    this.terminalIdentity.setPtyWorktree(pty, worktreeId, state.worktreeInferredFromCwd === true)
    if (state.incarnationId !== undefined) {
      if (pty.incarnationId !== null && state.incarnationId !== pty.incarnationId) {
        pty.agentSessionOwners = []
      }
      // A reused id's new process must not settle exit waits with the old process's code.
      if (state.incarnationId && state.incarnationId !== pty.incarnationId) {
        pty.lastExitCode = null
        pty.lastExitCause = null

        if (pty.incarnationId) {
          this.invalidatePtyIncarnationHandle(ptyId)
          this.terminalWaiters.rejectPty(ptyId, 'terminal_handle_stale')
          this.retirePredecessorPtyExitEvidence(pty)
        }
      }
      this.terminalIdentity.setPtyIncarnationId(pty, state.incarnationId)
    }
    if (state.agentSessionOwners !== undefined) {
      pty.agentSessionOwners = state.agentSessionOwners.map(cloneAgentSessionOwnerBinding)
    }
    if (state.connectionId !== undefined) {
      this.terminalIdentity.setPtyConnectionId(pty, state.connectionId)
      if (state.connectionId !== null) {
        this.terminalIdentity.setPtyWslDistro(pty, null)
        this.wslDistroByPtyId.delete(ptyId)
      }
    }
    this.settlePrunedRemoteScreen(pty)
    if (pty.worktreeId !== previousWorktreeId || pty.connectionId !== previousConnectionId) {
      this.onPtyWorkspaceAssigned(pty)
    }
    if (state.runtimeSessionOwned !== undefined) {
      pty.runtimeSessionOwned = state.runtimeSessionOwned
    }
    if (state.isWsl !== undefined) {
      this.terminalIdentity.setPtyIsWsl(pty, state.isWsl)
    }
    if (state.wslDistro !== undefined) {
      this.terminalIdentity.setPtyWslDistro(pty, state.wslDistro)
      if (state.wslDistro) {
        this.wslDistroByPtyId.set(ptyId, state.wslDistro)
      } else {
        this.wslDistroByPtyId.delete(ptyId)
      }
    }
    if (state.tabId !== undefined) {
      this.terminalIdentity.setPtyTabId(pty, state.tabId)
    }
    if (state.spawnPaneKey !== undefined) {
      pty.spawnPaneKey = state.spawnPaneKey
    }
    if (state.connected !== undefined) {
      this.terminalIdentity.setPtyConnected(pty, state.connected)
      pty.disconnectedAt = state.connected ? null : (pty.disconnectedAt ?? Date.now())
    }
    if (state.lastOutputAt !== undefined) {
      pty.lastOutputAt = maxTimestamp(pty.lastOutputAt, state.lastOutputAt)
    }
    if (state.preview !== undefined && state.preview.length > 0) {
      pty.tailPreview = state.preview
    }
    if (
      state.title !== undefined &&
      state.title !== null &&
      state.title.length > 0 &&
      state.title !== pty.title
    ) {
      const observedAt = this.nextTitleObservationSequence()
      pty.title = state.title
      pty.titleUpdatedAt = observedAt
      pty.titleObservedAtEpochMs = Date.now()
      this.setPtyManagementTitleFromObservedTitle(pty, state.title, observedAt)
    }
    // Bind URL enrichment at the common worktree-resolution point, including restore and controller discovery.
    advertisedUrlWatcher.bindPty(ptyId, worktreeId, pty.connectionId)
    if (!prior?.connected && pty.connected) {
      this.onPtyConnectedLive(ptyId)
    }
    if (prior !== null) {
      noteMainPaneRecordChange(this, prior, pty)
    }
    if (previousTitle !== pty.title) {
      // Agent CLIs retitle about once a second; only a crew showing this pane rereads names.
      this.crewChanges.notify(
        pty.paneKey
          ? scopedCrewChange(['names'], { paneKeys: new Set([pty.paneKey]) })
          : new Set(['names'])
      )
    }
    return pty
  }

  /** Keeps a pruned remote terminal's screen for its own process; an unknown process id proves nothing yet. */
  private settlePrunedRemoteScreen(pty: RuntimePtyWorktreeRecord): void {
    const model = this.headlessTerminals.get(pty.ptyId)
    const owner = model?.prunedRemote
    if (!model || !owner) {
      return
    }
    if (owner.connectionId !== pty.connectionId) {
      this.headlessRetention.dispose(pty.ptyId)
    } else if (!owner.incarnationId || owner.incarnationId === pty.incarnationId) {
      delete model.prunedRemote
    } else if (pty.incarnationId) {
      this.headlessRetention.dispose(pty.ptyId)
    }
  }

  /** Moves agent status keyed by a re-homed terminal's exported pane key to the pane it is in. */
  protected followExportedPaneKeys(): void {
    let paneOf: ReturnType<OrcaRuntimeWithRecordPtyWorktree['captureTerminalPaneReader']> | null =
      null
    followExportedPaneKeys(this.ptysById.values(), (pty) => {
      paneOf ??= this.captureTerminalPaneReader()
      return paneOf(pty).paneKey
    })
  }

  protected makeRuntimePaneKey(
    leaf: Pick<RuntimeSyncedLeaf, 'tabId' | 'leafId' | 'paneRuntimeId'>
  ): string {
    return isTerminalLeafId(leaf.leafId)
      ? makePaneKey(leaf.tabId, leaf.leafId)
      : `${leaf.tabId}:${leaf.paneRuntimeId}`
  }

  /** A reattached live process may print nothing; its silence is observed quiet from the first attach of this generation. */
  startReattachedOutputClock(
    ptyId: string,
    attached?: { pid?: number | null; incarnationId?: string }
  ): void {
    const pty = this.getOrCreatePtyWorktreeRecord(ptyId)
    if (pty && pty.lastOutputAt === null) {
      pty.outputObservedSince ??= Date.now()
    }
    // Why from the attach reply: discovery may never list this session (no refresh at reattach, or
    // another owner's failed inventory), and an old owner's rest-title read needs its root.
    if (pty && attached?.pid && attached.pid > 0 && getPtyExecutionHost(ptyId) === null) {
      pty.adoptedRootProcess = {
        incarnationId: attached.incarnationId ?? pty.incarnationId,
        pid: attached.pid
      }
    }
    awaitReattachedTerminalPaint(pty, Date.now())
  }

  /** Main saw this process start, so no later reattach of it this run hides a command start. */
  vouchSpawnedTerminal = (ptyId: string): void =>
    vouchTerminalSpawn(this.getOrCreatePtyWorktreeRecord(ptyId))

  protected getOrCreatePtyWorktreeRecord(ptyId: string): RuntimePtyWorktreeRecord | null {
    const existing = this.ptysById.get(ptyId)
    if (existing) {
      return existing
    }
    const inferredWorktreeId = filedWorkspaceOf(ptyId)
    if (!inferredWorktreeId) {
      return null
    }
    // Worktree-prefixed daemon ids preserve mobile summaries across graph gaps/reloads.
    return this.recordPtyWorktree(ptyId, inferredWorktreeId)
  }
}
