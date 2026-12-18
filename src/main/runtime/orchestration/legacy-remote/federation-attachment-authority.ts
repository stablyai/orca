import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { FederationEffect } from './federation-effects'
import {
  requireWorkerAuthority,
  type WorkerSetupReceipt
} from '../../rpc/methods/orchestration/worker/start/placement/worker-placement-topology'

/** Record created PTY custody before readiness wait so observation and handover pin the exact process. */
export function recordCreatedFederatedTerminalCustody(
  runtime: OrcaRuntimeService,
  stage: { db: OrchestrationDb; dispatchId: string; worktreeId: string; terminalHandle: string },
  created: boolean
): void {
  if (!created) {
    return
  }
  const authority = requireWorkerAuthority(runtime, stage.terminalHandle)
  stage.db.recordCreatedRemoteAttachmentTerminalCustody({
    dispatchId: stage.dispatchId,
    handle: stage.terminalHandle,
    paneKey: authority.paneKey,
    processIncarnation: authority.processIncarnation,
    worktreeId: stage.worktreeId,
    hostScope: authority.hostScope ?? null
  })
}

export function prepareFederatedAttachmentAuthority(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  dispatchId: string
  terminalHandle: string
  worktreeId: string
  setup: WorkerSetupReceipt
  effects: FederationEffect[]
  reusesTerminal: boolean
}): void {
  const { runtime, terminalHandle } = args
  const authority = requireWorkerAuthority(runtime, terminalHandle)
  args.db.prepareRemoteAttachmentAuthority({
    dispatchId: args.dispatchId,
    paneKey: authority.paneKey,
    processIncarnation: authority.processIncarnation,
    worktreeId: args.worktreeId,
    terminalHandle,
    setupState: args.setup.state,
    effects: args.effects,
    hostScope: authority.hostScope ?? null,
    terminalOwnership: args.reusesTerminal ? 'external' : 'created'
  })
  // Why: a reused pane may hold an earlier agent's exit; only exits after this attach are the worker's.
  runtime.forgetTerminalAgentExit(terminalHandle)
}
