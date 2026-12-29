import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import {
  applyWaitForSetupOutcome,
  type WorkerSetupReceipt
} from '../../rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import { recordCreatedFederatedTerminalCustody } from './federation-attachment-authority'
import { isFederationResidualEffect, type FederationEffect } from './federation-effects'
import { WORKER_SETTLED_STATE_SET } from '../terminal-authority/release/worker-terminal-ownership'

type FederationSetupStageArgs = {
  db: OrchestrationDb
  dispatchId: string
  worktreeId: string
  terminalHandle: string
  terminalCreation?: Pick<RuntimeTerminalCreate, 'ptyId' | 'incarnationId'>
  setup: WorkerSetupReceipt
  effects: FederationEffect[]
}

function recordStage(args: FederationSetupStageArgs, stage: string): void {
  args.db.remoteAttachments.recordRemoteAttachmentStage({
    dispatchId: args.dispatchId,
    stage,
    worktreeId: args.worktreeId,
    terminalHandle: args.terminalHandle,
    setupState: args.setup.state,
    effects: args.effects,
    residualResources: args.effects.filter(isFederationResidualEffect)
  })
}

export function beginFederatedReadinessStage(
  runtime: OrcaRuntimeService,
  args: FederationSetupStageArgs,
  created: boolean
): boolean {
  if (persistFederatedSetupSpawnFailure(args)) {
    try {
      recordCreatedFederatedTerminalCustody(runtime, args, created)
    } catch {
      // Setup spawn failure already persisted residuals; preserve that failure reason.
    }
    return false
  }
  persistFederatedReadinessStage(args)
  recordCreatedFederatedTerminalCustody(runtime, args, created)
  return true
}

export function persistFederatedReadinessStage(args: FederationSetupStageArgs): void {
  recordStage(args, 'terminal_readying')
}

export function persistFederatedSetupSpawnFailure(args: FederationSetupStageArgs): boolean {
  if (args.setup.startupPolicy !== 'wait-for-setup' || args.setup.state !== 'spawn_failed') {
    return false
  }
  recordStage(args, 'setup_start')
  return true
}

export function persistFederatedSetupWaitOutcome(
  args: FederationSetupStageArgs & { wait: { satisfied: boolean; status: string } }
): void {
  applyWaitForSetupOutcome(args.setup, args.effects, args.wait)
  if (args.setup.startupPolicy === 'wait-for-setup') {
    recordStage(args, args.setup.state === 'failed' ? 'setup_failed' : 'setup_settled')
  }
}

export function monitorFederatedSetup(
  args: FederationSetupStageArgs & { runtime: OrcaRuntimeService }
): void {
  const liveSetupTerminal = args.effects.find(
    (effect) => effect.kind === 'terminal' && effect.role === 'setup' && effect.id
  )
  // A Setup tab that already auto-closed leaves no terminal effect, only the receipt's handle.
  const setupHandle =
    liveSetupTerminal?.id ??
    args.effects.find((effect) => effect.kind === 'setup' && effect.terminalId)?.terminalId
  if (
    !setupHandle ||
    args.setup.startupPolicy !== 'start-immediately' ||
    args.setup.state !== 'running'
  ) {
    return
  }
  void args.runtime.parts.workspaceCreation
    .waitForSetupTerminalCompletion(setupHandle)
    .then((completion) => {
      const setupState = completion.exitCode === 0 ? 'succeeded' : 'failed'
      const effects = args.effects.map((effect) =>
        effect.kind === 'setup' ? { ...effect, state: setupState } : effect
      )
      const evidence = args.db.remoteAttachments.updateRemoteAttachmentSetupEvidence({
        dispatchId: args.dispatchId,
        setupState,
        effects
      })
      // Why: home reads setup_state through worker-show; a relayed success mail only wakes its coordinator.
      if (!evidence.changed || setupState === 'succeeded') {
        return
      }
      // Why: a running setup outlives its released worker; closing it then is no news to the coordinator.
      if (completion.exitCode === null && WORKER_SETTLED_STATE_SET.has(evidence.attachment.state)) {
        return
      }
      args.db.relayQueue.enqueueFederationRelay({
        dispatchId: args.dispatchId,
        direction: 'to_home',
        kind: 'status',
        payload: JSON.stringify({
          from: `dispatch:${args.dispatchId}`,
          subject: `Setup failed for worker ${args.dispatchId}`,
          body: '',
          type: 'status',
          priority: 'high',
          threadId: null,
          payload: JSON.stringify({
            dispatchId: args.dispatchId,
            setupState,
            terminalHandle: setupHandle
          })
        })
      })
    })
    .catch(() => undefined)
}
