import { OrchestrationStore } from '../orchestration-store'
import { OrchestrationError } from '../../orchestration-error'
import { dispatchAssigneeOrcaSessionId } from '../../addressing/session-lineage/dispatch-assignee-orca-session-id'
import type { RETAINED_CHAT_BEFORE_BRIEF_STAGE } from './restart-cut-worker-start'
import { isObservedWorkerProcessCurrent } from './worker-observed-process'

export class WorkerAuthorityStore extends OrchestrationStore {
  prepareStartingWorkerAuthority(params: {
    dispatchId: string
    handle: string
    /** Both null for a chat, which its Orca session ID identifies instead. */
    paneKey: string | null
    processIncarnation: string | null
    launchTokenHash?: string
    worktreeId: string
    effects: unknown[]
    setupState: string
    hostScope?: string | null
    stage?: typeof RETAINED_CHAT_BEFORE_BRIEF_STAGE | 'dispatch_input'
    // Created terminals acquire custody; external reuse transfers only an exact owned settled resource.
    terminalOwnership?: 'created' | 'external'
    /** The process Agent Sleep stopped in this same pane before resuming it as this one. */
    sleptProcessIncarnation?: string | null
  }): void {
    return this.notifyCrewAfter('prepareStartingWorkerAuthority', params, () => {
      // A retained follow-up already holds the write transaction that accepts its Dispatch.
      const ownsTransaction = !this.db.isTransaction
      if (ownsTransaction) {
        this.db.exec('BEGIN IMMEDIATE')
      }
      try {
        // Read under the transaction so guarded updates cannot race another state change.
        const dispatch = this.orchestration.dispatches.getDispatchContextById(params.dispatchId)
        const worker = this.orchestration.workerDispatches.getWorkerDispatch(params.dispatchId)
        if (!dispatch || dispatch.status !== 'pending' || worker?.state !== 'starting') {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Dispatch ${params.dispatchId} is not starting.`
          )
        }
        // A terminal this start created binds only the process its custody recorded, never a replacement.
        const custody = this.orchestration.workerTerminals.getWorkerTerminalResourceByOwner(
          params.dispatchId
        )
        if (
          params.terminalOwnership === 'created' &&
          custody?.process_incarnation &&
          custody.process_incarnation !== params.processIncarnation
        ) {
          throw new OrchestrationError(
            'worker_identity_changed',
            `Terminal ${params.handle} no longer runs the process Dispatch ${params.dispatchId} started.`
          )
        }
        if (
          dispatch.launch_token_hash &&
          params.launchTokenHash &&
          dispatch.launch_token_hash !== params.launchTokenHash
        ) {
          throw new OrchestrationError(
            'request_mismatch',
            `Dispatch ${params.dispatchId} already has a different launch-token commitment.`
          )
        }
        const existing = this.orchestration.dispatchLookup.findActiveDispatchForAssignee(
          params.handle,
          params.paneKey ?? undefined
        )
        if (existing && existing.id !== params.dispatchId) {
          throw new Error(
            `Terminal ${params.handle} already has an active dispatch (${existing.id} for task ${existing.task_id})`
          )
        }
        const endpointId =
          this.orchestration.workerDispatches.getWorkerDispatch(params.dispatchId)?.runtime_epoch ??
          null
        const contextUpdate = this.db
          .prepare(
            `UPDATE dispatch_contexts
         SET assignee_handle = ?, assignee_pane_key = ?, assignee_orca_session_id = ?,
             process_incarnation = ?, host_scope = ?,
             launch_token_hash = COALESCE(launch_token_hash, ?),
             worker_credential_hash = COALESCE(worker_credential_hash, (
               WITH RECURSIVE continued(id) AS (
                 VALUES (?)
                 UNION SELECT follow_up_of_dispatch_id FROM dispatch_contexts JOIN continued USING (id))
               -- CROSS JOIN: left to choose, SQLite reads every Dispatch first.
               SELECT ran.worker_credential_hash
               FROM continued CROSS JOIN dispatch_contexts ran USING (id)
               WHERE ran.worker_credential_hash IS NOT NULL
                 -- A start that Orca's own restart cut has its process only in its terminal's record.
                 AND ? IN (ran.process_incarnation, (SELECT process_incarnation
                   FROM worker_terminal_resources WHERE owner_dispatch_id = ran.id))
               LIMIT 1)),
             capability_revoked_at = NULL,
             consumer_generation = consumer_generation + 1
         WHERE id = ? AND status = 'pending'`
          )
          .run(
            params.handle,
            params.paneKey,
            dispatchAssigneeOrcaSessionId({
              handle: params.handle,
              processIncarnation: params.processIncarnation
            }),
            params.processIncarnation,
            params.hostScope ?? null,
            params.launchTokenHash ?? null,
            // Only work this one continues, in this same process, passes its credential on.
            dispatch.follow_up_of_dispatch_id,
            params.processIncarnation,
            params.dispatchId
          )
        if (contextUpdate.changes !== 1) {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Dispatch ${params.dispatchId} is not starting.`
          )
        }
        this.orchestration.mailboxDeliveries.fenceUnacknowledgedMailboxDeliveries(
          `dispatch:${params.dispatchId}`
        )
        const workerUpdate = this.db
          .prepare(
            `UPDATE worker_dispatches
         SET stage = ?, worktree_id = ?, agent_terminal_handle = ?,
             setup_state = ?, effects = ?, residual_resources = ?, updated_at = datetime('now')
         WHERE dispatch_id = ? AND state = 'starting'`
          )
          .run(
            params.stage ?? 'authority_attached',
            params.worktreeId,
            params.handle,
            params.setupState,
            JSON.stringify(params.effects),
            JSON.stringify(
              params.effects.filter((effect) =>
                Boolean(
                  effect &&
                  typeof effect === 'object' &&
                  ((effect as { action?: string }).action?.startsWith('created') ||
                    (effect as { action?: string }).action === 'reused_agent_terminal')
                )
              )
            ),
            params.dispatchId
          )
        if (workerUpdate.changes !== 1) {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Dispatch ${params.dispatchId} is not starting.`
          )
        }
        if (
          params.terminalOwnership &&
          !this.orchestration.workerTerminals.getWorkerTerminalResourceByOwner(params.dispatchId)
        ) {
          if (params.terminalOwnership === 'created') {
            this.orchestration.workerTerminals.createWorkerTerminalResourceStatement({
              dispatchId: params.dispatchId,
              worktreeId: params.worktreeId,
              terminalHandle: params.handle,
              paneKey: params.paneKey,
              processIncarnation: params.processIncarnation,
              endpointId,
              endpointIncarnation: params.processIncarnation,
              hostScope: params.hostScope,
              ownership: 'owned'
            })
          } else {
            // A chat has no process to transfer and remains the user's external resource.
            const exact =
              params.paneKey && params.processIncarnation
                ? { paneKey: params.paneKey, processIncarnation: params.processIncarnation }
                : null
            // A slept worker's custody names its stopped process; the resume in its pane inherits it.
            const transferable = exact
              ? this.orchestration.terminalTransfers.findTransferableWorkerTerminalResource({
                  terminalHandle: params.handle,
                  ...exact,
                  processIncarnation: params.sleptProcessIncarnation ?? exact.processIncarnation,
                  hostScope: params.hostScope ?? null
                })
              : undefined
            if (exact && transferable) {
              this.orchestration.workerTerminals.transferWorkerTerminalResourceStatement({
                resourceId: transferable.id,
                toDispatchId: params.dispatchId,
                terminalHandle: params.handle,
                ...exact,
                endpointId,
                endpointIncarnation: params.processIncarnation,
                hostScope: params.hostScope ?? null
              })
            } else {
              this.orchestration.workerTerminals.createWorkerTerminalResourceStatement({
                dispatchId: params.dispatchId,
                worktreeId: params.worktreeId,
                terminalHandle: params.handle,
                paneKey: params.paneKey,
                processIncarnation: params.processIncarnation,
                endpointId,
                endpointIncarnation: params.processIncarnation,
                hostScope: params.hostScope,
                ownership: 'external'
              })
            }
          }
        }
        if (ownsTransaction) {
          this.db.exec('COMMIT')
        }
      } catch (error) {
        if (ownsTransaction) {
          this.db.exec('ROLLBACK')
        }
        throw error
      }
    })
  }

  /** Record pane custody at creation so boot-time user input can relinquish it; lifecycle authority still waits for successful boot. */
  recordCreatedWorkerTerminalCustody(params: {
    dispatchId: string
    handle: string
    paneKey: string
    processIncarnation: string
    worktreeId: string
    hostScope?: string | null
  }): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // Recheck under the writer transaction: a Dispatch stopped during creation cannot acquire ownership.
      const dispatch = this.orchestration.dispatches.getDispatchContextById(params.dispatchId)
      const worker = this.orchestration.workerDispatches.getWorkerDispatch(params.dispatchId)
      if (!dispatch || dispatch.status !== 'pending' || worker?.state !== 'starting') {
        throw new OrchestrationError(
          'dispatch_inactive',
          `Dispatch ${params.dispatchId} is not starting.`
        )
      }
      if (!this.orchestration.workerTerminals.getWorkerTerminalResourceByOwner(params.dispatchId)) {
        this.orchestration.workerTerminals.createWorkerTerminalResourceStatement({
          dispatchId: params.dispatchId,
          worktreeId: params.worktreeId,
          terminalHandle: params.handle,
          paneKey: params.paneKey,
          processIncarnation: params.processIncarnation,
          endpointId: worker.runtime_epoch,
          endpointIncarnation: params.processIncarnation,
          hostScope: params.hostScope,
          ownership: 'owned'
        })
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  isObservedWorkerProcessCurrent(params: {
    dispatchId: string
    paneKey: string | null
    processIncarnation: string | null
  }): boolean {
    return isObservedWorkerProcessCurrent(this.orchestration, params)
  }
}
