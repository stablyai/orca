import { OrchestrationStore } from '../db/orchestration-store'
import type { RemoteDispatchAttachmentRow } from '../db/orchestration-records'
import { OrchestrationError } from '../orchestration-error'
import { isEquivalentPaneKey } from '../db/pane-key-match'
import { isObservedRemoteAttachmentProcessCurrent } from '../db/worker-dispatch/worker-observed-process'

export class RemoteAttachmentAuthorityStore extends OrchestrationStore {
  prepareRemoteAttachmentAuthority(params: {
    dispatchId: string
    paneKey: string
    processIncarnation: string
    worktreeId: string
    worktreeInstanceId?: string | null
    terminalHandle: string
    setupState: string
    effects: unknown[]
    hostScope?: string | null
    terminalOwnership?: 'created' | 'external'
  }): void {
    return this.notifyCrewAfter('prepareRemoteAttachmentAuthority', params, () => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const attachment = this.orchestration.remoteAttachments.getRemoteDispatchAttachment(
          params.dispatchId
        )
        if (!attachment || attachment.state !== 'starting') {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Remote Dispatch ${params.dispatchId} is not starting.`
          )
        }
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
            `Terminal ${params.terminalHandle} no longer runs the process Remote Dispatch ${params.dispatchId} started.`
          )
        }
        const active = this.orchestration.remoteStops.findActiveRemoteAttachmentForPane(
          params.paneKey
        )
        if (active && active.dispatch_id !== params.dispatchId) {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Terminal ${params.terminalHandle} already has active remote Dispatch ${active.dispatch_id}.`
          )
        }
        const result = this.db
          .prepare(
            `UPDATE remote_dispatch_attachments
         SET stage = 'authority_attached', pane_key = ?,
             process_incarnation = ?, worktree_id = ?, terminal_handle = ?, setup_state = ?,
             effects = ?, residual_resources = ?, updated_at = datetime('now'),
             consumer_generation = consumer_generation + 1
         WHERE dispatch_id = ? AND state = 'starting'`
          )
          .run(
            params.paneKey,
            params.processIncarnation,
            params.worktreeId,
            params.terminalHandle,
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
        if (result.changes !== 1) {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Remote Dispatch ${params.dispatchId} is not starting.`
          )
        }
        this.orchestration.mailboxDeliveries.fenceUnacknowledgedMailboxDeliveries(
          `dispatch:${params.dispatchId}`
        )
        if (
          params.terminalOwnership &&
          !this.orchestration.workerTerminals.getWorkerTerminalResourceByOwner(params.dispatchId)
        ) {
          const resource =
            params.terminalOwnership === 'external'
              ? this.orchestration.terminalTransfers.findTransferableWorkerTerminalResource({
                  terminalHandle: params.terminalHandle,
                  paneKey: params.paneKey,
                  processIncarnation: params.processIncarnation,
                  hostScope: params.hostScope ?? null
                })
              : undefined
          if (resource) {
            this.orchestration.workerTerminals.transferWorkerTerminalResourceStatement({
              resourceId: resource.id,
              toDispatchId: params.dispatchId,
              terminalHandle: params.terminalHandle,
              paneKey: params.paneKey,
              processIncarnation: params.processIncarnation,
              endpointId: attachment.runtime_epoch,
              endpointIncarnation: params.processIncarnation,
              hostScope: params.hostScope ?? null
            })
          } else {
            this.orchestration.workerTerminals.createWorkerTerminalResourceStatement({
              dispatchId: params.dispatchId,
              worktreeId: params.worktreeId,
              worktreeInstanceId: params.worktreeInstanceId ?? null,
              terminalHandle: params.terminalHandle,
              paneKey: params.paneKey,
              processIncarnation: params.processIncarnation,
              endpointId: attachment.runtime_epoch,
              endpointIncarnation: params.processIncarnation,
              hostScope: params.hostScope,
              ownership: params.terminalOwnership === 'created' ? 'owned' : 'external'
            })
          }
        }
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    })
  }

  markRemoteAttachmentReady(dispatchId: string, effects?: unknown[]): RemoteDispatchAttachmentRow {
    return this.notifyCrewAfter('markRemoteAttachmentReady', dispatchId, () => {
      const result = this.db
        .prepare(
          `UPDATE remote_dispatch_attachments
       SET state = 'ready', stage = 'input_accepted',
           effects = COALESCE(?, effects), updated_at = datetime('now')
       WHERE dispatch_id = ? AND state = 'starting'`
        )
        .run(effects ? JSON.stringify(effects) : null, dispatchId)
      if (result.changes !== 1) {
        throw new OrchestrationError(
          'dispatch_inactive',
          `Remote Dispatch ${dispatchId} is not starting.`
        )
      }
      return this.orchestration.remoteAttachments.getRemoteDispatchAttachment(dispatchId)!
    })
  }

  recordCreatedRemoteAttachmentTerminalCustody(params: {
    dispatchId: string
    handle: string
    paneKey: string
    processIncarnation: string
    worktreeId: string
    worktreeInstanceId?: string | null
    hostScope?: string | null
  }): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const attachment = this.orchestration.remoteAttachments.getRemoteDispatchAttachment(
        params.dispatchId
      )
      if (!attachment || attachment.state !== 'starting') {
        throw new OrchestrationError(
          'dispatch_inactive',
          `Remote Dispatch ${params.dispatchId} is not starting.`
        )
      }
      if (!this.orchestration.workerTerminals.getWorkerTerminalResourceByOwner(params.dispatchId)) {
        this.orchestration.workerTerminals.createWorkerTerminalResourceStatement({
          dispatchId: params.dispatchId,
          worktreeId: params.worktreeId,
          worktreeInstanceId: params.worktreeInstanceId ?? null,
          terminalHandle: params.handle,
          paneKey: params.paneKey,
          processIncarnation: params.processIncarnation,
          endpointId: attachment.runtime_epoch,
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

  failRemoteAttachment(
    dispatchId: string,
    stage: string,
    reason: string,
    unknown: boolean
  ): RemoteDispatchAttachmentRow {
    return this.notifyCrewAfter('failRemoteAttachment', dispatchId, () => {
      const state = unknown ? 'start_unknown' : 'failed'
      const result = this.db
        .prepare(
          `UPDATE remote_dispatch_attachments
       SET state = ?, stage = ?, last_error = ?, capability_hash = NULL,
           updated_at = datetime('now')
       WHERE dispatch_id = ? AND state = 'starting'`
        )
        .run(state, stage, reason, dispatchId)
      if (result.changes !== 1) {
        throw new OrchestrationError(
          'dispatch_inactive',
          `Remote Dispatch ${dispatchId} is not starting.`
        )
      }
      return this.orchestration.remoteAttachments.getRemoteDispatchAttachment(dispatchId)!
    })
  }

  isRemoteAttachmentProcessCurrent(params: {
    dispatchId: string
    paneKey: string | null
    processIncarnation: string | null
  }): boolean {
    const attachment = this.orchestration.remoteAttachments.getRemoteDispatchAttachment(
      params.dispatchId
    )
    return Boolean(
      attachment?.pane_key &&
      params.paneKey &&
      isEquivalentPaneKey(attachment.pane_key, params.paneKey) &&
      attachment.process_incarnation &&
      attachment.process_incarnation === params.processIncarnation
    )
  }

  isObservedRemoteAttachmentProcessCurrent(params: {
    dispatchId: string
    paneKey: string | null
    processIncarnation: string | null
  }): boolean {
    return isObservedRemoteAttachmentProcessCurrent(this.orchestration, params)
  }
}
