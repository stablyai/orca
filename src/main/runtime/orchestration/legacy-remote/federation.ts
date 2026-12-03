import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import { waitForWorkerAgentReady } from '../../terminal/wait/launched-agent-composer-readiness'
import { agentStartupBlockedMessage } from '../../terminal/wait/agent-startup-blocked-message'
import { buildDispatchPreamble } from '../workers/launch/worker-dispatch-preamble'
import { resolveDeliveryDispatchCliTarget } from '../workers/launch/orchestration-cli-command'
import { sendAgentTurn } from '../turn-delivery/send-agent-turn'
import { createWorkerBriefWriteGuard } from '../../terminal/wait/launched-agent-write-guard'
import { OrchestrationError } from '../orchestration-error'
import { defineOrchestrationMethod } from '../../rpc/methods/orchestration/access/orchestration-method-access'
import { assertOrchestrationWorktreeCreationSupported } from '../../rpc/methods/orchestration/worker/start/placement/folder-worktree-placement'
import {
  refuseUnmatchedWorkerSelector,
  workerStartTargetLabel
} from '../../rpc/methods/orchestration/worker/start/worker-start-selector-refusal'
import type { FederationEffect } from './federation-effects'
import { launchFederatedWorkerAgent } from './federated-worker-agent-launch'
import type { WorkerSetupReceipt } from '../../rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import {
  monitorFederatedSetup,
  persistFederatedReadinessStage,
  persistFederatedSetupSpawnFailure,
  persistFederatedSetupWaitOutcome
} from './federation-setup'
import { FederationAttachStartParams } from '../../../../shared/rpc-contract/orchestration/orchestration-federation-start-params'
import { failFederatedAttachmentWithReceipt } from './federation-start-receipt'
import { prepareFederationWorkerLaunchOnHost } from '../../rpc/methods/orchestration/worker/start/launch/worker-opencode-model-preflight'
import { reusedWorkerLaunchReceipt } from '../../rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'
import {
  isWorkerStartTimeoutWithinTimerLimit,
  resolveWorkerStartReadinessTimeoutMs
} from '../../../../shared/orchestration/orchestration-timing-budgets'
import { assertWorkerStartTaskSpecWithinPromptBudget } from '../../rpc/methods/orchestration/worker/start/admission/worker-start-prompt-budget'
import { prepareFederatedAttachmentAuthority } from './federation-attachment-authority'
import { resolveRpcWorkspaceCreatorProvenance } from '../../rpc/callers/workspace-creator-context'
import { claimTerminalForRemoteAttach } from '../db/worker-dispatch/worker-terminal-claim'
import { refuseUninstalledWorkerAgent } from '../../rpc/methods/orchestration/worker/start/launch/worker-agent-host-preflight'
import { reserveRemoteAttachmentWorkspace } from '../db/worker-dispatch/worker-workspace-exclusivity'

export const ORCHESTRATION_FEDERATION_ATTACH_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.federationAttachStart',
    access: {
      kind: 'localOnly',
      targets: { runId: 'run', dispatchId: 'dispatch', taskId: 'task', terminal: 'worker' }
    },
    requires: ['accounts'],
    permission: 'workspace',
    params: FederationAttachStartParams,
    handler: async (params, context) => {
      const { runtime, orchestrationMutation } = context
      if (!orchestrationMutation) {
        throw new OrchestrationError(
          'invalid_argument',
          'Federated worker attachment requires a durable retry request.'
        )
      }
      await assertWorkerStartTaskSpecWithinPromptBudget(params.taskSpec)
      if (!isWorkerStartTimeoutWithinTimerLimit(params.timeoutMs)) {
        throw new OrchestrationError(
          'invalid_argument',
          '--timeout-ms is too large for worker-start transport grace; the derived timeout must fit within the timer limit.'
        )
      }
      const readinessTimeoutMs = resolveWorkerStartReadinessTimeoutMs(params.timeoutMs)
      if (params.worktree === 'current' || params.worktree === 'new-child') {
        throw new OrchestrationError(
          'invalid_argument',
          'A remote worker requires an exact existing worktree or new-top-level.'
        )
      }
      const createsWorktree = params.worktree === 'new-top-level'
      const targetLabel = workerStartTargetLabel({
        ...params,
        createsWorktree,
        requestedWorktree: params.worktree
      })
      const { agent, launch } = await refuseUnmatchedWorkerSelector(targetLabel, () =>
        prepareFederationWorkerLaunchOnHost({ params, createsWorktree, runtime })
      )
      if (createsWorktree) {
        await refuseUnmatchedWorkerSelector(targetLabel, () =>
          assertOrchestrationWorktreeCreationSupported({
            runtime,
            repoSelector: params.repo as string,
            existingPlacement: 'an exact existing folder workspace'
          })
        )
      }
      // The same installed-agent check as every start, before anything is created here.
      await refuseUninstalledWorkerAgent(runtime, {
        agent,
        terminal: params.terminal,
        repoSelector: createsWorktree
          ? params.repo
          : (await runtime.showManagedTerminalWorkspace(params.worktree).catch(() => undefined))
              ?.repoId
      })

      const db = runtime.getOrchestrationDb()
      // Synchronous through the insert, so a racing start on the same terminal is refused before any wait.
      const releaseTerminalClaim = claimTerminalForRemoteAttach(db, params.terminal, runtime, {
        dispatchId: params.dispatchId,
        taskId: params.taskId
      })
      try {
        db.createRemoteDispatchAttachment({
          runId: params.runId,
          dispatchId: params.dispatchId,
          taskId: params.taskId,
          homePeerFingerprint: orchestrationMutation.callerFingerprint,
          protocolVersion: params.protocolVersion,
          runtimeEpoch: runtime.getRuntimeId(),
          depth: params.depth,
          mutationReceipt: orchestrationMutation
        })
      } catch (error) {
        releaseTerminalClaim()
        throw error
      }
      const effects: FederationEffect[] = []
      let failedStage = createsWorktree ? 'worktree_create' : 'worktree_resolve'
      let worktree
      let terminalHandle = params.terminal
      let terminalCreation: RuntimeTerminalCreate | undefined
      const setupSource = createsWorktree
        ? (params.setupSource ?? (params.setup ? 'explicit_request' : 'orchestration_default'))
        : 'existing_worktree'
      let setup: WorkerSetupReceipt = {
        requested: createsWorktree ? (params.setup ?? 'run') : 'not_applicable',
        effective: createsWorktree ? (params.setup ?? 'run') : 'not_applicable',
        source: setupSource,
        hookFound: false,
        startupPolicy: 'start-immediately',
        state: createsWorktree ? 'not_configured' : 'not_applicable'
      }
      try {
        const launchAgent = (existing?: { id: string }) =>
          launchFederatedWorkerAgent({
            runtime,
            db,
            params,
            agent,
            launchPreferences: launch.preferences,
            ...(existing
              ? { worktree: existing }
              : { creatorProvenance: resolveRpcWorkspaceCreatorProvenance(context) }),
            setupSource,
            effects,
            onSetup: (created) => {
              setup = created
            },
            onStage: (stage) => {
              failedStage = stage
            }
          })
        if (createsWorktree) {
          ;({ worktree, terminalHandle, terminalCreation } = await launchAgent())
        } else {
          worktree = await runtime.showManagedTerminalWorkspace(params.worktree).catch(() => {
            throw new OrchestrationError(
              'worktree_not_found_on_server',
              `Worktree ${params.worktree} was not found on the selected worker server.`
            )
          })
          // Before any terminal: refused while another worker keeps this workspace to itself.
          reserveRemoteAttachmentWorkspace(db, params.dispatchId, worktree.id)
          effects.push(
            { kind: 'worktree', action: 'reused', id: worktree.id },
            { kind: 'setup', action: 'not_applicable', state: 'not_applicable' }
          )
          if (terminalHandle) {
            const terminal = await runtime.showTerminal(terminalHandle)
            if (terminal.worktreeId !== worktree.id) {
              throw new OrchestrationError(
                'terminal_worktree_mismatch',
                `Terminal ${terminalHandle} does not belong to worktree ${worktree.id}.`
              )
            }
            if (!(await runtime.isTerminalRunningAgent(terminalHandle))) {
              throw new OrchestrationError(
                'agent_unconfigured',
                `Terminal ${terminalHandle} is not running a recognized agent.`
              )
            }
            launch.receipt = reusedWorkerLaunchReceipt(runtime, launch.receipt, {
              address: terminalHandle,
              terminalHandle,
              orcaSessionId: null
            })
            effects.push({
              kind: 'terminal',
              role: 'agent',
              action: 'reused',
              id: terminalHandle
            })
          } else {
            failedStage = 'terminal_create'
            ;({ terminalHandle, terminalCreation } = await launchAgent(worktree))
          }
        }
        if (!worktree || !terminalHandle) {
          throw new Error('Federated worker topology did not resolve.')
        }
        const setupStage = {
          db,
          dispatchId: params.dispatchId,
          worktreeId: worktree.id,
          terminalHandle,
          setup,
          effects
        }
        if (persistFederatedSetupSpawnFailure(setupStage)) {
          failedStage = 'setup_start'
          throw new Error('Setup terminal failed to start before the gated agent launch.')
        }
        persistFederatedReadinessStage(setupStage)
        failedStage = 'agent_readiness'
        const wait = await waitForWorkerAgentReady(runtime, terminalHandle, {
          agent,
          reusesTerminal: Boolean(params.terminal),
          creation: terminalCreation,
          timeoutMs: readinessTimeoutMs
        })
        persistFederatedSetupWaitOutcome({ ...setupStage, wait })
        if (!wait.satisfied) {
          if (setup.state === 'failed') {
            failedStage = 'setup_wait'
          }
          throw new Error(
            wait.blockedReason
              ? await agentStartupBlockedMessage(runtime, terminalHandle, wait.blockedReason)
              : `Agent did not become ready (${wait.status}).`
          )
        }
        prepareFederatedAttachmentAuthority({
          runtime,
          db,
          dispatchId: params.dispatchId,
          worktreeId: worktree.id,
          terminalHandle,
          setup,
          effects,
          reusesTerminal: Boolean(params.terminal)
        })
        failedStage = 'dispatch_input'
        // A shell back at its prompt also reads as ready, so the brief needs the agent found in front.
        const briefGuard = createWorkerBriefWriteGuard(runtime, agent, !params.terminal)
        const prompt = await sendAgentTurn({
          kind: 'terminal',
          runtime,
          handle: terminalHandle,
          ...(briefGuard ? { beforeWrite: briefGuard.beforeWrite } : {}),
          turn: {
            purpose: 'dispatch-preamble',
            operationId: orchestrationMutation.requestId,
            body: buildDispatchPreamble({
              taskId: params.taskId,
              dispatchId: params.dispatchId,
              taskSpec: params.taskSpec,
              coordinatorHandle: 'Run home (relayed by Orca)',
              workerHandle: terminalHandle,
              devMode: params.devMode,
              // Enforce the execution host's nesting cap using its own setting.
              canDispatchSubWorkers: (params.depth ?? 1) < runtime.getNestedWorkerMaxDepth(),
              subWorkersInOwnRun: true,
              ...(await resolveDeliveryDispatchCliTarget(runtime, terminalHandle, {
                recheckLiveForeground: Boolean(params.terminal),
                fallbackAgent: params.terminal ? null : agent
              }))
            })
          }
        }).finally(() => briefGuard?.dispose())
        effects.push({
          kind: 'dispatch_input',
          role: 'agent',
          id: terminalHandle,
          state: 'accepted'
        })
        const attachment = db.markRemoteAttachmentReady(params.dispatchId, effects)
        monitorFederatedSetup({ ...setupStage, runtime })
        return {
          dispatchId: params.dispatchId,
          state: attachment.state,
          stage: attachment.stage,
          runtimeEpoch: runtime.getRuntimeId(),
          worktreeId: worktree.id,
          terminalHandle,
          setup,
          launch: launch.receipt,
          effects,
          ...(prompt.prompt ? { prompt: prompt.prompt } : {}),
          residualResources: []
        }
      } catch (error) {
        return failFederatedAttachmentWithReceipt({
          db,
          dispatchId: params.dispatchId,
          runtimeEpoch: runtime.getRuntimeId(),
          failedStage,
          error,
          setup,
          launch: launch.receipt
        })
      } finally {
        releaseTerminalClaim()
      }
    }
  })
]
