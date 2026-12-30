import { residualWorkerEffects } from '../readiness/worker-setup-gate'
import type { RuntimeTerminalCreate } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
/** Use the shared executor for new workers; structured worktrees omit startup agent, then resolve host support before chat creation.
 * Keep worker lineage/effects and background presentation in factories; caller passes the pre-decided mode.
 * Structured create refusals fail start through the worker error contract instead of silently downgrading. */

import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { CoordinatorChatPermission } from '../worker-chat-permission'
import { executeAgentLaunch } from '../../../../../../../agent-launch/agent-launch-executor'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { WORKER_START_VOCABULARY } from '../../../structured-workers/orchestration-worker-start-mode'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { tearDownFailedWorkerStart } from '../readiness/failed-worker-start-teardown'
import type { WorkerStartInput } from '../worker-start-input'
import type { WorkerEffect, WorkerSetupReceipt } from './worker-placement-topology'
import {
  findEarlierSameNameWorker,
  formatSameNameWorkerWarning,
  type SameNameWorker
} from '../../../../../../orchestration/db/worker-dispatch/same-name-worker-start'
import { createWorkerWorktree, type WorkerWorktreeCreationTarget } from './worker-worktree-creation'
import { workerSurfaceFactory, type WorkerStructuredSession } from './worker-surface-factory'
import type { ReopenedWorker, WorkerFollowUp } from '../../follow-up/worker-follow-up-placement'
import {
  joinWorkerStartWarnings,
  structuredWorkerLaunchReceipt,
  type OrchestrationWorkerLaunchReceipt
} from '../launch/worker-launch-preferences'
import { appliedSavedArguments } from '../launch/worker-saved-arguments'
import { recordWorkerLaunchObservation } from '../../../../../../orchestration/workers/launch/worker-launch-observation'
import { resolveWorkerPlacementStartupPrompt } from '../launch/windows-worker-startup-prompt'
import type { WorkerStartResources } from '../launch/worker-start-resources'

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
  /** True when the agent runs in its new worktree's startup terminal, the only one wait-for-setup wraps. */
  inStartupTerminal?: boolean
}

type WorkerAgentPlacementArgs = {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  dispatchId: string
  taskId: string
  terminalTitle: string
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
  launch: {
    preferences: AgentLaunchPreferences | undefined
    receipt: OrchestrationWorkerLaunchReceipt
  }
  effects: WorkerEffect[]
  resources: WorkerStartResources
  onSetup?: (setup: WorkerSetupReceipt) => void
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
  const reopened =
    existing && (await args.followUp?.reopen?.(args.dispatchId, args.launch.preferences))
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
      launch: reopened.chat ? chatWorkerReceipt(args, reopened.chatOptions) : args.launch.receipt,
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
    args.db.dispatchBriefs.recordDispatchBriefContext(args.dispatchId, { extraSpec })
  }
  const startupPrompt = await resolveWorkerPlacementStartupPrompt(args)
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
  let sameNameWorker: SameNameWorker | undefined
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
        accountEnv: args.mode.mode === 'terminal' ? args.resources.accountEnv : undefined,
        // The worker's own factory builds the create from the dispatch, so the target carries none.
        target: existing
          ? { kind: 'existing', worktree: existing.id }
          : { kind: 'create-worktree', create: {} },
        ...(args.launch.preferences ? { sessionOptions: args.launch.preferences } : {}),
        launchSource: 'orchestration'
      },
      decidedMode: args.mode,
      vocabulary: WORKER_START_VOCABULARY,
      onStage: (stage) =>
        args.onStage(stage === 'worktree_create' ? 'worktree_create' : 'terminal_create'),
      workspaces: {
        createRecoveryShell: async (worktreeId) => {
          const shell = await args.runtime.parts.launches.createTerminal(`id:${worktreeId}`, {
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
        createWorktree: async ({ startupAgent, promisedAgentChat, onWorkspaceCreated }) => {
          if (startupAgent && (args.resources.skill || args.resources.pendingSkill)) {
            throw new Error(
              'This host cannot attach --skill to a terminal worker. Use Chat mode on the executing host.'
            )
          }
          const target = requirePlacement(args.creationTarget)
          sameNameWorker = await findEarlierSameNameWorker(args.runtime, args.db, {
            dispatchId: args.dispatchId,
            name: args.params.name,
            repoSelector: target.repoSelector
          })
          created = await createWorkerWorktree({
            runtime: args.runtime,
            db: args.db,
            dispatchId: args.dispatchId,
            requestedWorktree: args.requestedWorktree,
            terminalTitle: args.terminalTitle,
            target,
            orchestrationContext: {
              taskId: args.taskId,
              orchestrationRunId: args.orchestrationRunId
            },
            params: args.params,
            agent,
            accountEnv: args.resources.accountEnv,
            pipelinePermission: args.params.pipelinePermission,
            // The executor withholds the startup agent exactly when the worker is to be a session.
            withAgentTerminal: startupAgent !== undefined,
            promisedAgentChat,
            onWorkspaceCreated,
            ...(args.launch.preferences ? { launchPreferences: args.launch.preferences } : {}),
            ...(startupPrompt ? { startupPrompt } : {}),
            ...(onStartupPromptCarry ? { onStartupPromptCarry } : {}),
            effects: args.effects
          })
          args.onSetup?.(created.setupReceipt)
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
    const dispatch = args.db.workerDispatches.getWorkerDispatch(args.dispatchId)!
    args.db.workerStages.recordWorkerStage({
      dispatchId: args.dispatchId,
      stage: dispatch.stage,
      effects: args.effects,
      residualResources: mergeResidualResources(
        dispatch.residual_resources,
        residualWorkerEffects(args.effects)
      )
    })
    // The caller only sees a returned placement, so a session made before this throw is ours.
    await tearDownFailedWorkerStart({
      runtime: args.runtime,
      structuredSession,
      dispatchId: args.dispatchId,
      error
    })
    throw error
  }
  const warning = joinWorkerStartWarnings(
    created && sameNameWorker && formatSameNameWorkerWarning(sameNameWorker, created.worktree.id),
    created?.warning,
    launched.warning
  )
  const agentTerminal = created?.terminalCreation ?? terminalCreation
  return {
    mode: launched.receipt,
    launch: launchedWorkerReceipt(args, structuredSession, agentTerminal),
    worktree: existing ?? requirePlacement(created?.worktree),
    terminalHandle: launched.outcome.handle,
    terminalCreation: agentTerminal,
    structuredSession,
    setupReceipt: created?.setupReceipt ?? EXISTING_WORKTREE_SETUP,
    ...(startupPromptCarried ? { startupPromptCarried: true } : {}),
    ...(created?.terminalHandle ? { inStartupTerminal: true } : {}),
    ...(warning ? { warning } : {})
  }
}

function launchedWorkerReceipt(
  args: WorkerAgentPlacementArgs,
  session: WorkerStructuredSession | null,
  terminal: RuntimeTerminalCreate | undefined
): OrchestrationWorkerLaunchReceipt {
  const receipt = session ? chatWorkerReceipt(args, session.options) : args.launch.receipt
  const savedArguments = appliedSavedArguments({
    runtime: args.runtime,
    agent: args.agent,
    chat: session !== null,
    requested: args.launch.preferences,
    terminal
  })
  return savedArguments && receipt.effective
    ? { ...receipt, effective: { ...receipt.effective, savedArguments } }
    : receipt
}

/** A chat runs on its session's saved options, whatever the start requested. */
function chatWorkerReceipt(
  args: WorkerAgentPlacementArgs,
  options: Readonly<Record<string, string>> | undefined
): OrchestrationWorkerLaunchReceipt {
  const receipt = structuredWorkerLaunchReceipt(args.launch.receipt, options)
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

/** A checkout recorded before a later step threw stays listed beside this attempt's effects. */
function mergeResidualResources(stored: string, effects: WorkerEffect[]): unknown[] {
  let recorded: unknown[] = []
  try {
    const parsed: unknown = JSON.parse(stored || '[]')
    recorded = Array.isArray(parsed) ? parsed : []
  } catch {
    recorded = []
  }
  const key = (resource: unknown): string | null =>
    typeof resource === 'object' && resource !== null && 'id' in resource && 'kind' in resource
      ? `${String(resource.kind)}:${String(resource.id)}`
      : null
  const listed = new Set(effects.map(key))
  const unlisted = recorded.filter((resource) => {
    const id = key(resource)
    return id === null || !listed.has(id)
  })
  return [...unlisted, ...effects]
}
