import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
/** Execute terminalOnly on the receiving host with federation's agent-first worktree/background-terminal factories. The dispatch brief is delivered later. */

import type { AgentLaunchPreferences } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { executeAgentLaunch } from '../../../agent-launch/agent-launch-executor'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import {
  formatUnattendedSetupSkipWarning,
  readUnattendedSetupTrustContext,
  resolveUnattendedSetupLaunch
} from '../../../workspace-hooks/effective-hook-config'
import {
  joinWorkerStartWarnings,
  reusedWorkerLaunchReceipt,
  type OrchestrationWorkerLaunchReceipt
} from '../../rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'
import { OrchestrationError } from '../orchestration-error'
import { WORKER_START_VOCABULARY } from '../../rpc/methods/orchestration/structured-workers/orchestration-worker-start-mode'
import type { WorkerSetupReceipt } from '../../rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import { resolveWorkerWorktreeName } from '../../rpc/methods/orchestration/worker/start/placement/worker-worktree-creation'
import {
  appendFederationSetupEffect,
  appendFederationTerminalEffects,
  type FederationEffect
} from './federation-effects'
import type { FederationAttachStartInput } from '../../../../shared/rpc-contract/orchestration/orchestration-federation-start-params'
import type { Worktree } from '../../../../shared/worktree/types'
import { repoWorktreeHostScope } from '../terminal-authority/release/terminal-less-worker-release'

const TERMINAL_ONLY_MESSAGE = 'A federated worker starts a terminal agent only.'

export async function launchFederatedWorkerAgent(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  params: FederationAttachStartInput
  agent: TuiAgent | undefined
  launchPreferences: AgentLaunchPreferences | undefined
  /** The workspace to start in; absent creates the new top-level worktree the params describe. */
  worktree?: { id: string }
  /** The paired client that asked, so its own sidebar counts the new worktree as its own. */
  creatorProvenance?: Worktree['creatorProvenance']
  setupSource: string
  effects: FederationEffect[]
  /** The created worktree's setup receipt, as soon as it exists, so a later failure reports it. */
  onSetup: (setup: WorkerSetupReceipt, warning?: string) => void
  onStage: (stage: 'worktree_create' | 'terminal_create') => void
}): Promise<{
  worktree: { id: string }
  terminalHandle: string
  terminalCreation?: RuntimeTerminalCreate
  warning?: string
}> {
  const { runtime, db, params, effects } = args
  if (!args.agent) {
    // Validation refuses a fresh launch with no agent; this only narrows the type.
    throw new Error(
      'A configured --agent is required when federated worker-start creates a terminal.'
    )
  }
  const agent = args.agent
  const terminalTitle = params.taskDisplayName || `worker-${params.taskId}`
  let created: { id: string } | undefined
  let terminalCreation: RuntimeTerminalCreate | undefined
  let createWarning: string | undefined
  const launched = await executeAgentLaunch({
    runtime,
    intent: {
      agent,
      // Federation's own factory builds the create from the attachment, so the target carries none.
      target: args.worktree
        ? { kind: 'existing', worktree: args.worktree.id }
        : { kind: 'create-worktree', create: {} },
      ...(args.launchPreferences ? { sessionOptions: args.launchPreferences } : {}),
      launchSource: 'orchestration'
    },
    terminalOnly: true,
    vocabulary: WORKER_START_VOCABULARY,
    onStage: (stage) =>
      args.onStage(stage === 'worktree_create' ? 'worktree_create' : 'terminal_create'),
    workspaces: {
      createWorktree: async ({ startupAgent }) => {
        // Agent-first is the only create here; a structured pre-flight must not reach it.
        if (startupAgent === undefined) {
          throw new Error(TERMINAL_ONLY_MESSAGE)
        }
        const { repo } = params
        if (!repo) {
          // Validation refuses this before the attachment exists; this only narrows the types.
          throw new Error('A remote new-top-level worktree requires an explicit --repo.')
        }
        db.recordRemoteAttachmentStage({
          dispatchId: params.dispatchId,
          stage: 'worktree_creating'
        })
        const repoInfo = await runtime.showRepo(repo)
        const setupLaunch = resolveUnattendedSetupLaunch(
          repoInfo,
          params.setup,
          readUnattendedSetupTrustContext(runtime)
        )
        const result = await runtime.createManagedWorktree({
          onStartupTerminalCreated: (terminal) => {
            terminalCreation = terminal
            // Persist immediately so a post-spawn provisioning failure never reads as terminal-less.
            db.recordRemoteAttachmentStage({
              dispatchId: params.dispatchId,
              stage: 'worktree_creating',
              terminalHandle: terminal.handle
            })
          },
          repoSelector: repo,
          ...(await resolveWorkerWorktreeName(runtime, repo, params.name)),
          baseBranch: params.baseBranch,
          displayName: params.displayName,
          displayNameKind: params.displayNameKind,
          comment: params.comment,
          // setupDecision runs setup without the legacy runHooks activation side effect.
          runHooks: false,
          setupDecision: setupLaunch.decision,
          ...(setupLaunch.approvedSetupHashes?.length
            ? { approvedSetupHashes: setupLaunch.approvedSetupHashes }
            : {}),
          awaitTerminalProvisioning: true,
          observeSetupCompletion: true,
          createdWithAgent: agent,
          startupAgent: agent,
          startupTitle: terminalTitle,
          startupLaunchSource: 'orchestration',
          startupSuppressUpdatePrompt: true,
          ...(args.launchPreferences ? { startupLaunchPreferences: args.launchPreferences } : {}),
          activate: false,
          ...(args.creatorProvenance ? { creatorProvenance: args.creatorProvenance } : {}),
          ...(params.botOwner ? { botOwner: { ...params.botOwner, how: 'created' as const } } : {}),
          orchestrationProvenance: {
            taskId: params.taskId,
            ...(params.runId ? { orchestrationRunId: params.runId } : {})
          },
          lineage: params.crossStoreParent
            ? {
                crossStoreParent: params.crossStoreParent,
                ...(params.crossStoreParentInferredFrom
                  ? { crossStoreParentInferredFrom: params.crossStoreParentInferredFrom }
                  : {})
              }
            : { noParent: true }
        })
        created = result.worktree
        const terminalHandle = result.startupTerminal?.handle
        effects.push({
          kind: 'worktree',
          action: params.crossStoreParent ? 'created_child' : 'created_top_level',
          id: result.worktree.id,
          name: result.worktree.displayName,
          createdAt: result.worktree.createdAt ?? Date.now(),
          hostScope: repoWorktreeHostScope(repoInfo),
          baseRef: result.worktree.baseRef
        })
        db.recordRemoteAttachmentStage({
          dispatchId: params.dispatchId,
          stage: 'worktree_created',
          worktreeId: result.worktree.id,
          ...(terminalHandle ? { terminalHandle } : {}),
          effects
        })
        const setup: WorkerSetupReceipt = {
          requested: params.setup ?? 'inherit',
          effective:
            result.setupTrustMismatch ||
            result.setupReceipt?.state === 'skipped' ||
            result.setupReceipt?.unapprovedSharedSetupSkipped
              ? 'skip'
              : setupLaunch.decision,
          source: args.setupSource,
          hookFound: result.setupReceipt?.hookFound ?? false,
          startupPolicy: result.setupReceipt?.startupPolicy ?? 'start-immediately',
          state: result.setupReceipt?.state ?? 'not_configured'
        }
        createWarning = joinWorkerStartWarnings(
          result.warning,
          formatUnattendedSetupSkipWarning({
            hookFound: setup.hookFound,
            state: setup.state,
            setupTrustMismatch: Boolean(result.setupTrustMismatch),
            skippedUnapprovedSharedHooks: setupLaunch.skippedUnapprovedSharedHooks
          })
        )
        args.onSetup(setup, createWarning)
        if (!terminalHandle) {
          throw new Error(result.warning ?? 'Agent-first worktree creation returned no terminal.')
        }
        const listed = await runtime.listTerminals(`id:${result.worktree.id}`, undefined, {
          includeVisualLayouts: false
        })
        appendFederationTerminalEffects(
          effects,
          listed.terminals,
          terminalHandle,
          result.setupReceipt?.terminalHandle
        )
        appendFederationSetupEffect(effects, setup)
        return { worktreeId: result.worktree.id, startupTerminalHandle: terminalHandle }
      }
    },
    surfaces: {
      createStructuredSession: () => {
        throw new Error(TERMINAL_ONLY_MESSAGE)
      },
      createTerminalAgent: async ({ worktreeId }) => {
        const terminal = await runtime.createTerminal(`id:${worktreeId}`, {
          // Resolve agent ids through TUI config: cursor is the desktop app, its CLI is cursor-agent.
          startupAgent: agent,
          launchSource: 'orchestration',
          suppressStartupUpdatePrompt: true,
          ...(args.launchPreferences ? { launchPreferences: args.launchPreferences } : {}),
          title: terminalTitle,
          presentation: 'background'
        })
        effects.push({ kind: 'terminal', role: 'agent', action: 'created', id: terminal.handle })
        terminalCreation = terminal
        return { handle: terminal.handle, terminalCreation: terminal }
      }
    }
  })
  const worktree = args.worktree ?? created
  if (!worktree) {
    throw new Error('Federated worker topology did not resolve.')
  }
  const warning = joinWorkerStartWarnings(createWarning, launched.warning)
  return {
    worktree,
    terminalHandle: launched.outcome.handle,
    terminalCreation,
    ...(warning ? { warning } : {})
  }
}

/** Resolve the worktree a federated attachment reuses, and its live agent terminal when one is named. */
export async function reuseFederatedAttachmentTerminal(args: {
  runtime: OrcaRuntimeService
  params: FederationAttachStartInput
  terminalHandle: string | undefined
  launch: { receipt: OrchestrationWorkerLaunchReceipt }
  effects: FederationEffect[]
}): Promise<{ id: string }> {
  const { runtime, params, terminalHandle, launch, effects } = args
  const worktree = await runtime.showManagedTerminalWorkspace(params.worktree).catch(() => {
    throw new OrchestrationError(
      'worktree_not_found_on_server',
      `Worktree ${params.worktree} was not found on the selected worker server.`
    )
  })
  effects.push(
    { kind: 'worktree', action: 'reused', id: worktree.id },
    { kind: 'setup', action: 'not_applicable', state: 'not_applicable' }
  )
  if (!terminalHandle) {
    return worktree
  }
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
  effects.push({ kind: 'terminal', role: 'agent', action: 'reused', id: terminalHandle })
  return worktree
}
