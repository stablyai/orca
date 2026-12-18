import type { RemoteDispatchAttachmentRow } from '../db/orchestration-records'
import { OrchestrationError } from '../orchestration-error'
import { isEquivalentPaneKey } from '../db/pane-key-match'
import { matchesPreBindWorkerCustody } from '../db/worker-dispatch/worker-dispatch-authority'
import type { OrchestrationDb } from '../db/orchestration-db'

export function prepareRemoteAttachmentAuthority(
  this: OrchestrationDb,
  params: {
    dispatchId: string
    paneKey: string
    processIncarnation: string
    worktreeId: string
    terminalHandle: string
    setupState: string
    effects: unknown[]
    hostScope?: string | null
    terminalOwnership?: 'created' | 'external'
  }
): void {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const attachment = this.getRemoteDispatchAttachment(params.dispatchId)
    if (!attachment || attachment.state !== 'starting') {
      throw new OrchestrationError(
        'dispatch_inactive',
        `Remote Dispatch ${params.dispatchId} is not starting.`
      )
    }
    const custody = this.getWorkerTerminalResourceByOwner(params.dispatchId)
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
    const active = this.findActiveRemoteAttachmentForPane(params.paneKey)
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
    this.fenceUnacknowledgedMailboxDeliveries(`dispatch:${params.dispatchId}`)
    if (params.terminalOwnership && !this.getWorkerTerminalResourceByOwner(params.dispatchId)) {
      const resource =
        params.terminalOwnership === 'external'
          ? this.findTransferableWorkerTerminalResource({
              terminalHandle: params.terminalHandle,
              paneKey: params.paneKey,
              processIncarnation: params.processIncarnation,
              hostScope: params.hostScope ?? null
            })
          : undefined
      if (resource) {
        this.transferWorkerTerminalResourceStatement({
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
        this.createWorkerTerminalResourceStatement({
          dispatchId: params.dispatchId,
          worktreeId: params.worktreeId,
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
}

export function markRemoteAttachmentReady(
  this: OrchestrationDb,
  dispatchId: string,
  effects?: unknown[]
): RemoteDispatchAttachmentRow {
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
  return this.getRemoteDispatchAttachment(dispatchId) as RemoteDispatchAttachmentRow
}

export function recordCreatedRemoteAttachmentTerminalCustody(
  this: OrchestrationDb,
  params: {
    dispatchId: string
    handle: string
    paneKey: string
    processIncarnation: string
    worktreeId: string
    hostScope?: string | null
  }
): void {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const attachment = this.getRemoteDispatchAttachment(params.dispatchId)
    if (!attachment || attachment.state !== 'starting') {
      throw new OrchestrationError(
        'dispatch_inactive',
        `Remote Dispatch ${params.dispatchId} is not starting.`
      )
    }
    if (!this.getWorkerTerminalResourceByOwner(params.dispatchId)) {
      this.createWorkerTerminalResourceStatement({
        dispatchId: params.dispatchId,
        worktreeId: params.worktreeId,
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

export function failRemoteAttachment(
  this: OrchestrationDb,
  dispatchId: string,
  stage: string,
  reason: string,
  unknown: boolean
): RemoteDispatchAttachmentRow {
  const state = unknown ? 'start_unknown' : 'failed'
  const ownsTransaction = !this.db.isTransaction
  if (ownsTransaction) {
    this.db.exec('BEGIN IMMEDIATE')
  }
  try {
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
    const attachment = this.getRemoteDispatchAttachment(dispatchId) as RemoteDispatchAttachmentRow
    if (!unknown) {
      const resource = this.getWorkerTerminalResourceByOwner(dispatchId)
      if (resource && resource.terminal_handle === attachment.terminal_handle) {
        this.db
          .prepare(
            `UPDATE remote_dispatch_attachments
             SET pane_key = ?, process_incarnation = ?
             WHERE dispatch_id = ? AND state = 'failed' AND process_incarnation IS NULL`
          )
          .run(resource.pane_key, resource.process_incarnation, dispatchId)
      }
    }
    if (ownsTransaction) {
      this.db.exec('COMMIT')
    }
    return this.getRemoteDispatchAttachment(dispatchId) as RemoteDispatchAttachmentRow
  } catch (error) {
    if (ownsTransaction) {
      this.db.exec('ROLLBACK')
    }
    throw error
  }
}

export function isRemoteAttachmentProcessCurrent(
  this: OrchestrationDb,
  params: {
    dispatchId: string
    paneKey: string | null
    processIncarnation: string | null
  }
): boolean {
  const attachment = this.getRemoteDispatchAttachment(params.dispatchId)
  return Boolean(
    attachment?.pane_key &&
    params.paneKey &&
    isEquivalentPaneKey(attachment.pane_key, params.paneKey) &&
    attachment.process_incarnation &&
    attachment.process_incarnation === params.processIncarnation
  )
}

/** Terminal inspection identity check: accepts bound attachment identity or owned created custody before readiness binds it. */
export function isObservedRemoteAttachmentProcessCurrent(
  this: OrchestrationDb,
  params: {
    dispatchId: string
    paneKey: string | null
    processIncarnation: string | null
  }
): boolean {
  if (this.isRemoteAttachmentProcessCurrent(params)) {
    return true
  }
  const attachment = this.getRemoteDispatchAttachment(params.dispatchId)
  if (!attachment || attachment.pane_key || attachment.process_incarnation) {
    return false
  }
  return matchesPreBindWorkerCustody(this, {
    dispatchId: params.dispatchId,
    state: attachment.state,
    recordedTerminalHandle: attachment.terminal_handle,
    paneKey: params.paneKey,
    processIncarnation: params.processIncarnation
  })
}

export type RemoteDispatchAttachmentAuthorityMethods = {
  prepareRemoteAttachmentAuthority: typeof prepareRemoteAttachmentAuthority
  recordCreatedRemoteAttachmentTerminalCustody: typeof recordCreatedRemoteAttachmentTerminalCustody
  markRemoteAttachmentReady: typeof markRemoteAttachmentReady
  failRemoteAttachment: typeof failRemoteAttachment
  isRemoteAttachmentProcessCurrent: typeof isRemoteAttachmentProcessCurrent
  isObservedRemoteAttachmentProcessCurrent: typeof isObservedRemoteAttachmentProcessCurrent
}

export function attachRemoteDispatchAttachmentAuthority(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    prepareRemoteAttachmentAuthority,
    recordCreatedRemoteAttachmentTerminalCustody,
    markRemoteAttachmentReady,
    failRemoteAttachment,
    isRemoteAttachmentProcessCurrent,
    isObservedRemoteAttachmentProcessCurrent
  })
}
