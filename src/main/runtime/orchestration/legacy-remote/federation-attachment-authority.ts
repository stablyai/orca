import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import { OrchestrationError } from '../orchestration-error'
import type { FederationEffect } from './federation-effects'
import {
  requireWorkerAuthority,
  type WorkerSetupReceipt
} from '../../rpc/methods/orchestration/worker/start/placement/worker-placement-topology'

/** Record created PTY custody before readiness wait so observation and handover pin the exact process. */
export function recordCreatedFederatedTerminalCustody(
  runtime: OrcaRuntimeService,
  stage: {
    db: OrchestrationDb
    dispatchId: string
    worktreeId: string
    worktreeInstanceId?: string | null
    terminalHandle: string
    terminalCreation?: Pick<RuntimeTerminalCreate, 'ptyId' | 'incarnationId'>
  },
  created: boolean
): void {
  if (!created) {
    return
  }
  const authority = requireWorkerAuthority(runtime, stage.terminalHandle)
  const createdIncarnation =
    stage.terminalCreation?.ptyId && stage.terminalCreation.incarnationId
      ? `${stage.terminalCreation.ptyId}:${stage.terminalCreation.incarnationId}`
      : null
  if (createdIncarnation && authority.processIncarnation !== createdIncarnation) {
    throw new OrchestrationError(
      'worker_identity_changed',
      `Terminal ${stage.terminalHandle} no longer runs the process Remote Dispatch ${stage.dispatchId} started.`
    )
  }
  stage.db.remoteAuthority.recordCreatedRemoteAttachmentTerminalCustody({
    dispatchId: stage.dispatchId,
    handle: stage.terminalHandle,
    paneKey: authority.paneKey,
    processIncarnation: authority.processIncarnation,
    worktreeId: stage.worktreeId,
    worktreeInstanceId: stage.worktreeInstanceId ?? null,
    hostScope: authority.hostScope ?? null
  })
}

export function prepareFederatedAttachmentAuthority(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  dispatchId: string
  terminalHandle: string
  worktreeId: string
  worktreeInstanceId?: string | null
  setup: WorkerSetupReceipt
  effects: FederationEffect[]
  reusesTerminal: boolean
}): void {
  const { runtime, terminalHandle } = args
  const authority = requireWorkerAuthority(runtime, terminalHandle)
  args.db.remoteAuthority.prepareRemoteAttachmentAuthority({
    dispatchId: args.dispatchId,
    paneKey: authority.paneKey,
    processIncarnation: authority.processIncarnation,
    worktreeId: args.worktreeId,
    worktreeInstanceId: args.worktreeInstanceId ?? null,
    terminalHandle,
    setupState: args.setup.state,
    effects: args.effects,
    hostScope: authority.hostScope ?? null,
    terminalOwnership: args.reusesTerminal ? 'external' : 'created'
  })
  // Why: a reused pane may hold an earlier agent's exit; only exits after this attach are the worker's.
  runtime.parts.agents.forgetTerminalAgentExit(terminalHandle)
}
