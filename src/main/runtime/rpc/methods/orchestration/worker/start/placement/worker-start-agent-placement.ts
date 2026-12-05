import type { RuntimeTerminalCreate } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
/** Use the shared executor for new workers; structured worktrees omit startup agent, then resolve host support before chat creation.
 * Keep worker lineage/effects and background presentation in factories; caller passes the pre-decided mode.
 * Structured create refusals fail start through the worker error contract instead of silently downgrading. */

import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { CoordinatorChatPermission } from '../worker-chat-permission'
import { executeAgentLaunch } from '../../../../../../../agent-launch/agent-launch-executor'
import { agentPromptRequiredForLaunch } from '../../../../../../../../shared/agent-launch/startup/tui-agent-startup'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { WORKER_START_VOCABULARY } from '../../../structured-workers/orchestration-worker-start-mode'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { tearDownFailedWorkerStart } from '../readiness/failed-worker-start-teardown'
import type { WorkerStartInput } from '../worker-start-input'
import type { WorkerEffect, WorkerSetupReceipt } from './worker-placement-topology'
import { createWorkerWorktree, type WorkerWorktreeCreationTarget } from './worker-worktree-creation'
import { workerSurfaceFactory, type WorkerStructuredSession } from './worker-surface-factory'
import type { ReopenedWorker, WorkerFollowUp } from '../../follow-up/worker-follow-up-placement'
import {
  joinWorkerStartWarnings,
  structuredWorkerLaunchReceipt,
  type OrchestrationWorkerLaunchReceipt
} from '../launch/worker-launch-preferences'
import { recordWorkerLaunchObservation } from '../../../../../../orchestration/workers/launch/worker-launch-observation'
import { resolveWorkerPlacementStartupPrompt } from '../launch/windows-worker-startup-prompt'

/** Name only the two required fields so untyped worktree accessors cannot introduce any into unions. */
type PlacedWorktree = { id: string; repoId: string }

export type WorkerAgentPlacement = {
  /** The mode that actually ran; a created worktree can settle it later than the caller could. */
  mode: WorkerStartModeReceipt
  /** What launched; a chat worker runs the model and effort its session seeded. */
  launch: OrchestrationWorkerLaunchReceipt
  worktree: PlacedWorktree
  terminalHandle: string
  terminalCreation?: RuntimeTerminalCreate
  structuredSession: WorkerStructuredSession | null
  setupReceipt: WorkerSetupReceipt
  warning?: string
  /** Set when a follow-up brought a closed worker back instead of launching one. */
  reopened?: ReopenedWorker
  /** Context the fresh agent's Task carries in place of the conversation it could not reopen. */
  extraSpec?: string
  /** True when the Windows brief pointer rode the fresh terminal's launch command line. */
  startupPromptCarried?: boolean
  /** Set when the task rode the launch line (env-carrier); no typed preamble is delivered. */
  promptCarried?: boolean
}

type WorkerAgentPlacementArgs = {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  dispatchId: string
  taskId: string
  /** The worker task's original bytes; env-carrier agents (doubao) carry them on the launch, so
   *  the worker starts on its task instead of failing closed on an empty prompt plan. */
  taskSpec: string
  params: WorkerStartInput
  requestedWorktree: string
  /** Present only when this start creates a worktree. */
  creationTarget: WorkerWorktreeCreationTarget | undefined
  orchestrationRunId: string
  /** The already-resolved placement, present only when this start does not create one. */
  resolvedWorktree: PlacedWorktree | undefined
  /** Decided before the dispatch record; for an existing worktree, already settled on its host. */
  mode: WorkerStartModeReceipt
  parentPermission: CoordinatorChatPermission | undefined
  agent: TuiAgent | undefined
  /** A named custom agent's own command, resolved from the saved entry; it replaces the base
   *  agent's Settings command for this launch only. */
  launchCommand?: string
  launch: {
    preferences: AgentLaunchPreferences | undefined
    receipt: OrchestrationWorkerLaunchReceipt
  }
  effects: WorkerEffect[]
  /** Attributes a throw to the step that was running, the way the caller's own stages do. */
  onStage: (stage: string) => void
  /** A follow-up continuing a worker; a closed one is brought back in place of a launch. */
  followUp?: WorkerFollowUp | undefined
}

/** Setup evidence for existing placements and failures before placement creation. */
export const EXISTING_WORKTREE_SETUP: WorkerSetupReceipt = {
  requested: 'not_applicable',
  effective: 'not_applicable',
  source: 'existing_worktree',
  hookFound: false,
  startupPolicy: 'start-immediately',
  state: 'not_applicable'
}

export async function placeWorkerAgent(
  args: WorkerAgentPlacementArgs
): Promise<WorkerAgentPlacement> {
  const existing = args.creationTarget ? undefined : requirePlacement(args.resolvedWorktree)
  if (existing && args.params.terminal) {
    args.effects.push({
      kind: 'terminal',
      role: 'agent',
      action: 'reused',
      id: args.params.terminal
    })
    return {
      mode: args.mode,
      launch: args.launch.receipt,
      worktree: existing,
      terminalHandle: args.params.terminal,
      structuredSession: null,
      setupReceipt: EXISTING_WORKTREE_SETUP
    }
  }
  const reopened = existing && (await args.followUp?.reopen?.(args.dispatchId))
  if (existing && reopened) {
    args.effects.push({
      kind: 'terminal',
      role: 'agent',
      // Only a resumed tab is Orca's to clean up; a chat keeps its conversation.
      action: reopened.chat ? 'reused' : 'created',
      id: reopened.handle
    })
    return {
      mode: args.mode,
      launch: args.launch.receipt,
      worktree: existing,
      terminalHandle: reopened.handle,
      structuredSession: null,
      setupReceipt: EXISTING_WORKTREE_SETUP,
      reopened
    }
  }
  const extraSpec = reopened === null ? args.followUp?.earlierWork : undefined
  if (extraSpec) {
    // Persist before spawn so `orchestration brief` sees earlierWork immediately on fresh launch.
    args.db.recordDispatchBriefContext(args.dispatchId, { extraSpec })
  }
  const startupPrompt =
    args.agent && agentPromptRequiredForLaunch(args.agent)
      ? // An env-carrier agent's plan cannot be built without the task itself: it rides the
        // launch environment, so the full spec (not the brief pointer) is the startup prompt.
        args.taskSpec
      : await resolveWorkerPlacementStartupPrompt(args)
  const launched = await launchWorkerAgent(args, existing, startupPrompt)
  // A reopen refused before spawning anything: the fresh agent gets the earlier work instead.
  return extraSpec ? { ...launched, extraSpec } : launched
}

async function launchWorkerAgent(
  args: WorkerAgentPlacementArgs,
  existing: PlacedWorktree | undefined,
  startupPrompt: string | undefined
): Promise<WorkerAgentPlacement> {
  const agent = requireAgent(args.agent)
  let created: Awaited<ReturnType<typeof createWorkerWorktree>> | undefined
  let structuredSession: WorkerStructuredSession | null = null
  let terminalCreation: RuntimeTerminalCreate | undefined
  let startupPromptCarried = false
  const onStartupPromptCarry = startupPrompt
    ? (carried: boolean) => void (startupPromptCarried = carried)
    : undefined
  let launched: Awaited<ReturnType<typeof executeAgentLaunch>>
  try {
    launched = await executeAgentLaunch({
      runtime: args.runtime,
      intent: {
        agent,
        // The worker's own factory builds the create from the dispatch, so the target carries none.
        target: existing
          ? { kind: 'existing', worktree: existing.id }
          : { kind: 'create-worktree', create: {} },
        ...(args.launch.preferences ? { sessionOptions: args.launch.preferences } : {}),
        launchSource: 'orchestration',
        // Only agents whose launch cannot be built without the prompt get it here; every other
        // worker still receives its brief as the typed dispatch preamble after readiness.
        ...(agentPromptRequiredForLaunch(agent)
          ? { prompt: { text: args.taskSpec, delivery: 'submit' as const } }
          : {})
      },
      decidedMode: args.mode,
      vocabulary: WORKER_START_VOCABULARY,
      onStage: (stage) =>
        args.onStage(stage === 'worktree_create' ? 'worktree_create' : 'terminal_create'),
      workspaces: {
        createRecoveryShell: async (worktreeId) => {
          const shell = await args.runtime.createTerminal(`id:${worktreeId}`, {
            surfaceOwner: false
          })
          args.effects.push({
            kind: 'terminal',
            role: 'recovery_shell',
            action: 'created',
            id: shell.handle,
            tabId: shell.tabId
          })
        },
        createWorktree: async ({
          startupAgent,
          promisedAgentChat,
          onWorkspaceCreated,
          startupPrompt,
          onStartupPromptCarry
        }) => {
          created = await createWorkerWorktree({
            runtime: args.runtime,
            db: args.db,
            dispatchId: args.dispatchId,
            requestedWorktree: args.requestedWorktree,
            target: requirePlacement(args.creationTarget),
            orchestrationContext: {
              taskId: args.taskId,
              orchestrationRunId: args.orchestrationRunId
            },
            params: args.params,
            agent,
            // The executor withholds the startup agent exactly when the worker is to be a session.
            withAgentTerminal: startupAgent !== undefined,
            promisedAgentChat,
            onWorkspaceCreated,
            ...(args.launchCommand ? { launchCommand: args.launchCommand } : {}),
            ...(args.launch.preferences ? { launchPreferences: args.launch.preferences } : {}),
            ...(startupPrompt ? { startupPrompt } : {}),
            ...(onStartupPromptCarry ? { onStartupPromptCarry } : {}),
            effects: args.effects
          })
          return {
            worktreeId: created.worktree.id,
            startupTerminalHandle: created.terminalHandle,
            startupTerminalCreation: created.terminalCreation
          }
        }
      },
      surfaces: workerSurfaceFactory(
        args,
        agent,
        (terminal) => {
          terminalCreation = terminal
        },
        (session) => {
          structuredSession = session
        },
        startupPrompt,
        onStartupPromptCarry
      )
    })
  } catch (error) {
    // The caller only sees a returned placement, so a session made before this throw is ours.
    await tearDownFailedWorkerStart({
      runtime: args.runtime,
      structuredSession,
      dispatchId: args.dispatchId,
      error
    })
    throw error
  }
  const warning = joinWorkerStartWarnings(created?.warning, launched.warning)
  return {
    mode: launched.receipt,
    launch: launchedWorkerReceipt(args, structuredSession),
    worktree: existing ?? requirePlacement(created?.worktree),
    terminalHandle: launched.outcome.handle,
    terminalCreation: created?.terminalCreation ?? terminalCreation,
    structuredSession,
    setupReceipt: created?.setupReceipt ?? EXISTING_WORKTREE_SETUP,
    ...(startupPromptCarried && !agentPromptRequiredForLaunch(agent)
      ? { startupPromptCarried: true }
      : {}),
    // An env-carrier agent's task rode the launch line; no typed preamble is delivered.
    ...(agentPromptRequiredForLaunch(agent) ? { promptCarried: true } : {}),
    ...(warning ? { warning } : {})
  }
}

function launchedWorkerReceipt(
  args: WorkerAgentPlacementArgs,
  session: WorkerStructuredSession | null
): OrchestrationWorkerLaunchReceipt {
  if (!session) {
    return args.launch.receipt
  }
  const receipt = structuredWorkerLaunchReceipt(args.launch.receipt, session.options)
  recordWorkerLaunchObservation(args.db, args.dispatchId, receipt)
  return receipt
}

const requireResolved = <T>(value: T | undefined, label: string): T => {
  if (!value) {
    throw new Error(`Worker topology did not resolve ${label}.`)
  }
  return value
}
const requirePlacement = <T>(placement: T | undefined): T =>
  requireResolved(placement, 'a placement')
const requireAgent = (agent: TuiAgent | undefined): TuiAgent => requireResolved(agent, 'an agent')
