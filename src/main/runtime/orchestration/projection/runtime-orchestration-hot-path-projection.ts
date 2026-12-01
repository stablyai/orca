import type { OrchestrationDb } from '../db/orchestration-db'
import type { DispatchContextRow, RunRow } from '../db/orchestration-records'
import type { WorkerTerminalResourceRow } from '../terminal-authority/release/worker-terminal-ownership'
import { resolveStructuredWorkerAuthority } from '../terminal-authority/structured-sessions/structured-worker-authority'
import { structuredMailboxCustody } from '../mailbox/routing/structured-session-mail-target'
import { isStructuredWorkerHandle } from '../../../../shared/orchestration/workers/structured-worker-handle'
import { structuredWorkerProcessIncarnation } from '../terminal-authority/structured-sessions/structured-worker-identity'

type HotPathRunEntry = Pick<
  RunRow,
  | 'id'
  | 'coordinator_handle'
  | 'coordinator_orca_session_id'
  | 'coordinator_orca_session_id_generation'
  | 'consumer_generation'
>

export type HotPathPaneWorkerAuthority = {
  paneKey: string
  dispatchId: string
  terminalHandle: string
  ownershipState: WorkerTerminalResourceRow['ownership_state']
}

function isChatCoordinatedRun(run: RunRow): boolean {
  return (
    run.legacy === 0 &&
    ((run.coordinator_handle === null && run.coordinator_orca_session_id !== null) ||
      isStructuredWorkerHandle(run.coordinator_handle))
  )
}

function isLiveTerminal(terminal: WorkerTerminalResourceRow): boolean {
  return terminal.ownership_state !== 'released' && terminal.release_state !== 'released'
}

/**
 * Lightweight in-memory projection for hot-path runtime checks (16ms graph ticks,
 * live structured agent presence, pane->worker authority, and structured mailbox custody).
 * Seeded once on DB attach and updated incrementally from post-commit change events so
 * hot paths perform zero SQLite reads.
 */
export class RuntimeOrchestrationHotPathProjection {
  private db: OrchestrationDb | null = null
  private unsubscribeChanges: (() => void) | undefined
  private unsubscribeClose: (() => void) | undefined
  private hasDispatches = false
  private readonly activeDispatchesById = new Map<string, DispatchContextRow>()
  private readonly activeDispatchByHandle = new Map<string, DispatchContextRow>()
  private readonly activeDispatchByPaneKey = new Map<string, DispatchContextRow>()
  private readonly terminalByOwner = new Map<string, WorkerTerminalResourceRow>()
  private readonly terminalByHandle = new Map<string, WorkerTerminalResourceRow>()
  private readonly terminalByIncarnation = new Map<string, WorkerTerminalResourceRow>()
  private readonly paneAuthorityByPaneKey = new Map<string, HotPathPaneWorkerAuthority>()
  private readonly runsById = new Map<string, HotPathRunEntry>()
  private readonly recordedStructuredSessionIds = new Set<string>()
  private readonly memoryDbView: OrchestrationDb

  constructor() {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the hot-path read methods below are accessed by structuredMailboxCustody / resolveStructuredWorkerAuthority.
    this.memoryDbView = {
      getRun: (runId: string) => this.runsById.get(runId),
      getDispatchContextById: (dispatchId: string) => this.activeDispatchesById.get(dispatchId),
      findActiveDispatchForAssignee: (handle: string, paneKey?: string) =>
        this.activeDispatchByHandle.get(handle) ??
        (paneKey ? this.activeDispatchByPaneKey.get(paneKey) : undefined),
      getWorkerTerminalResourceByHandle: (handle: string) => this.terminalByHandle.get(handle),
      getWorkerTerminalResourceByProcessIncarnation: (incarnation: string) =>
        this.terminalByIncarnation.get(incarnation),
      hasRecordedStructuredWorkerSession: (sessionId: string, incarnation: string) =>
        this.recordedStructuredSessionIds.has(sessionId) ||
        this.terminalByIncarnation.has(incarnation)
    } as unknown as OrchestrationDb
  }

  attach(db: OrchestrationDb): void {
    this.detach()
    this.db = db
    this.seedFromDb(db)
    this.unsubscribeChanges = db.onChangeEvents((events) => {
      if (this.db !== db) {
        return
      }
      let fullReseed = false
      let sawDeletion = false
      const changedDispatchIds = new Set<string>()
      const changedRunIds = new Set<string>()
      for (const event of events) {
        if (event.kind === 'workerStatus') {
          if (!event.dispatchId) {
            fullReseed = true
          } else if (event.change === 'deleted') {
            sawDeletion = true
            if (
              this.activeDispatchesById.has(event.dispatchId) ||
              this.terminalByOwner.has(event.dispatchId)
            ) {
              changedDispatchIds.add(event.dispatchId)
            }
          } else {
            changedDispatchIds.add(event.dispatchId)
          }
        } else if (event.kind === 'runChanged') {
          if (!event.runId) {
            fullReseed = true
          } else if (event.change === 'deleted') {
            this.runsById.delete(event.runId)
          } else {
            changedRunIds.add(event.runId)
          }
        }
      }
      if (fullReseed) {
        this.seedFromDb(db)
        return
      }
      for (const dispatchId of changedDispatchIds) {
        this.applyDispatchDelta(db, dispatchId)
      }
      for (const runId of changedRunIds) {
        this.applyRunDelta(db, runId)
      }
      if (sawDeletion && this.activeDispatchesById.size === 0) {
        this.hasDispatches = db.hasAnyDispatchContexts()
      }
    })
    this.unsubscribeClose = db.onClose(() => {
      if (this.db === db) {
        this.detach()
      }
    })
  }

  detach(): void {
    this.unsubscribeChanges?.()
    this.unsubscribeChanges = undefined
    this.unsubscribeClose?.()
    this.unsubscribeClose = undefined
    this.db = null
    this.clearState()
  }

  hasAnyDispatchContexts(): boolean {
    this.db?.flushChangeEvents()
    return this.hasDispatches
  }

  getActiveDispatch(dispatchId: string): DispatchContextRow | undefined {
    this.db?.flushChangeEvents()
    return this.activeDispatchesById.get(dispatchId)
  }

  getPaneWorkerAuthority(paneKey: string): HotPathPaneWorkerAuthority | null {
    this.db?.flushChangeEvents()
    return this.paneAuthorityByPaneKey.get(paneKey) ?? null
  }

  isLiveStructuredAgent(handle: string): boolean {
    if (!this.db) {
      return false
    }
    this.db.flushChangeEvents()
    return Boolean(resolveStructuredWorkerAuthority(handle, this.memoryDbView))
  }

  isChatMailbox(mailbox: string): boolean {
    if (!this.db) {
      return false
    }
    this.db.flushChangeEvents()
    return typeof structuredMailboxCustody(mailbox, this.memoryDbView) === 'object'
  }

  private clearState(): void {
    this.hasDispatches = false
    this.activeDispatchesById.clear()
    this.activeDispatchByHandle.clear()
    this.activeDispatchByPaneKey.clear()
    this.terminalByOwner.clear()
    this.terminalByHandle.clear()
    this.terminalByIncarnation.clear()
    this.paneAuthorityByPaneKey.clear()
    this.runsById.clear()
    this.recordedStructuredSessionIds.clear()
  }

  private seedFromDb(db: OrchestrationDb): void {
    this.clearState()
    const snapshot = db.readHotPathProjectionSnapshot()
    this.hasDispatches = snapshot.hasAnyDispatchContexts
    for (const dispatch of snapshot.activeDispatches) {
      this.indexActiveDispatch(dispatch)
    }
    for (const terminal of snapshot.workerTerminals) {
      this.indexTerminal(terminal)
    }
    for (const sessionId of snapshot.recordedStructuredSessionIds) {
      this.recordedStructuredSessionIds.add(sessionId)
    }
    for (const run of snapshot.runs) {
      this.runsById.set(run.id, run)
    }
  }

  private applyRunDelta(db: OrchestrationDb, runId: string): void {
    const run = db.getRun(runId)
    if (run && isChatCoordinatedRun(run)) {
      this.runsById.set(run.id, run)
    } else {
      this.runsById.delete(runId)
    }
  }

  private applyDispatchDelta(db: OrchestrationDb, dispatchId: string): void {
    const { dispatch, terminal } = db.readHotPathDispatchDelta(dispatchId)
    this.unindexActiveDispatch(dispatchId)
    if (dispatch) {
      this.hasDispatches = true
      if (
        dispatch.assignee_orca_session_id &&
        dispatch.assignee_handle &&
        isStructuredWorkerHandle(dispatch.assignee_handle)
      ) {
        this.recordedStructuredSessionIds.add(dispatch.assignee_orca_session_id)
      }
      if (dispatch.status === 'pending' || dispatch.status === 'dispatched') {
        this.indexActiveDispatch(dispatch)
      }
    }
    const previousTerminal = this.terminalByOwner.get(dispatchId)
    if (previousTerminal) {
      this.unindexTerminal(previousTerminal)
    }
    if (
      terminal &&
      (isLiveTerminal(terminal) || isStructuredWorkerHandle(terminal.terminal_handle))
    ) {
      this.indexTerminal(terminal)
    }
  }

  private indexActiveDispatch(dispatch: DispatchContextRow): void {
    this.activeDispatchesById.set(dispatch.id, dispatch)
    if (dispatch.assignee_handle) {
      this.activeDispatchByHandle.set(dispatch.assignee_handle, dispatch)
    }
    if (dispatch.assignee_pane_key) {
      this.activeDispatchByPaneKey.set(dispatch.assignee_pane_key, dispatch)
    }
  }

  private unindexActiveDispatch(dispatchId: string): void {
    const previous = this.activeDispatchesById.get(dispatchId)
    if (!previous) {
      return
    }
    this.activeDispatchesById.delete(dispatchId)
    if (
      previous.assignee_handle &&
      this.activeDispatchByHandle.get(previous.assignee_handle)?.id === dispatchId
    ) {
      this.activeDispatchByHandle.delete(previous.assignee_handle)
    }
    if (
      previous.assignee_pane_key &&
      this.activeDispatchByPaneKey.get(previous.assignee_pane_key)?.id === dispatchId
    ) {
      this.activeDispatchByPaneKey.delete(previous.assignee_pane_key)
    }
  }

  private indexTerminal(terminal: WorkerTerminalResourceRow): void {
    this.terminalByOwner.set(terminal.owner_dispatch_id, terminal)
    if (terminal.terminal_handle) {
      this.terminalByHandle.set(terminal.terminal_handle, terminal)
    }
    if (terminal.process_incarnation) {
      this.terminalByIncarnation.set(terminal.process_incarnation, terminal)
      if (isStructuredWorkerHandle(terminal.terminal_handle)) {
        const prefix = structuredWorkerProcessIncarnation('')
        if (terminal.process_incarnation.startsWith(prefix)) {
          this.recordedStructuredSessionIds.add(terminal.process_incarnation.slice(prefix.length))
        }
      }
    }
    if (terminal.pane_key && isLiveTerminal(terminal)) {
      this.paneAuthorityByPaneKey.set(terminal.pane_key, {
        paneKey: terminal.pane_key,
        dispatchId: terminal.owner_dispatch_id,
        terminalHandle: terminal.terminal_handle,
        ownershipState: terminal.ownership_state
      })
    }
  }

  private unindexTerminal(terminal: WorkerTerminalResourceRow): void {
    this.terminalByOwner.delete(terminal.owner_dispatch_id)
    if (
      terminal.terminal_handle &&
      this.terminalByHandle.get(terminal.terminal_handle)?.id === terminal.id
    ) {
      this.terminalByHandle.delete(terminal.terminal_handle)
    }
    if (
      terminal.process_incarnation &&
      this.terminalByIncarnation.get(terminal.process_incarnation)?.id === terminal.id
    ) {
      this.terminalByIncarnation.delete(terminal.process_incarnation)
    }
    if (
      terminal.pane_key &&
      this.paneAuthorityByPaneKey.get(terminal.pane_key)?.dispatchId === terminal.owner_dispatch_id
    ) {
      this.paneAuthorityByPaneKey.delete(terminal.pane_key)
    }
  }
}
