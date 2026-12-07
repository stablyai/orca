import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { FederationEffect } from './federation-effects'
import type { WorkerSetupReceipt } from '../../rpc/methods/orchestration/worker/start/placement/worker-placement-topology'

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
  const authority = runtime.getOrchestrationDispatchAuthority(terminalHandle)
  const paneKey = authority?.paneKey ?? runtime.getTerminalPaneKey(terminalHandle)
  const processIncarnation =
    authority?.processIncarnation ?? runtime.getTerminalProcessIncarnation(terminalHandle)
  if (!paneKey || !processIncarnation) {
    throw new Error('stable_pane_required')
  }
  args.db.prepareRemoteAttachmentAuthority({
    dispatchId: args.dispatchId,
    paneKey,
    processIncarnation,
    worktreeId: args.worktreeId,
    worktreeInstanceId: args.worktreeInstanceId ?? null,
    terminalHandle,
    setupState: args.setup.state,
    effects: args.effects,
    hostScope: authority?.hostScope ? JSON.stringify(authority.hostScope) : null,
    terminalOwnership: args.reusesTerminal ? 'external' : 'created'
  })
  // Why: a reused pane may hold an earlier agent's exit; only exits after this attach are the worker's.
  runtime.forgetTerminalAgentExit(terminalHandle)
}
