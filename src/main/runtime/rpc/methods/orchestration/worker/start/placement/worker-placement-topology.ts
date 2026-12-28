import type { TerminalCreateOptions } from '../../../../../../terminal/launch/terminal-create-options'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import type { RuntimeTerminalCreate } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import {
  homeTabListOf,
  type NewChatTabPerson
} from '../../../../../../../bots/team-share/teammate-rules'
import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  narrowStructuredLaunchSeedOptions,
  structuredLaunchModelSeedOptions
} from '../../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { workerChatPermissionMode, type CoordinatorChatPermission } from '../worker-chat-permission'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '../../../../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { supportedStructuredSeedOptions } from '../../../../../../agent-session/installation/structured-agent-runtime-metadata'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { AgentPromptExpectedBinding } from '../../../../../../terminal/input/agent-prompt-write-options'
import { createStructuredWorkerSession } from '../../../structured-workers/orchestration-structured-worker-session'
import { dispatchReportMailbox } from '../../../../../../orchestration/workers/reports/dispatch-report-mailbox'
import { WORKER_SETTLED_STATE_SET } from '../../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'

export type WorkerEffect = {
  kind: 'worktree' | 'terminal' | 'setup' | 'dispatch_input'
  action?: string
  role?: string
  id?: string
  /** A created worktree's name, so the coordinator can tell the user where the worker runs. */
  name?: string
  /** Epoch ms when a created worktree finished creation, for cleanup ownership checks without a terminal row. */
  createdAt?: number
  /** JSON WorkerTerminalHostScope where a created worktree lives, so remote/SSH workspaces never match local ones. */
  hostScope?: string
  /** Ref a created worktree's branch started from. */
  baseRef?: string
  state?: string
  tabId?: string
  leafId?: string
  requested?: string
  effective?: string
  source?: string
  hookFound?: boolean
  startupPolicy?: string
  terminalId?: string
  /** A structured worker's chat session, kept so a restart that cuts its start can close it. */
  sessionId?: string
  surface?: 'visible' | 'background'
  warning?: string
}

export type WorkerSetupReceipt = {
  requested: 'run' | 'skip' | 'inherit' | 'not_applicable'
  effective: 'run' | 'skip' | 'inherit' | 'not_applicable'
  source: string
  hookFound: boolean
  startupPolicy: 'start-immediately' | 'wait-for-setup'
  state:
    | 'running'
    | 'succeeded'
    | 'failed'
    | 'skipped'
    | 'not_configured'
    | 'spawn_failed'
    | 'not_applicable'
}

export function requireWorkerAuthority(runtime: OrcaRuntimeService, terminalHandle: string) {
  const authority = runtime.getOrchestrationDispatchAuthority(terminalHandle)
  const paneKey = authority?.paneKey ?? runtime.getTerminalPaneKey(terminalHandle)
  const processIncarnation =
    authority?.processIncarnation ?? runtime.getTerminalProcessIncarnation(terminalHandle)
  if (!paneKey || !processIncarnation) {
    throw new Error('stable_pane_required')
  }
  return {
    paneKey,
    processIncarnation,
    ...(authority?.launchTokenHash ? { launchTokenHash: authority.launchTokenHash } : {}),
    ...(authority?.hostScope ? { hostScope: JSON.stringify(authority.hostScope) } : {})
  }
}

export async function createWorkerTerminal(
  runtime: OrcaRuntimeService,
  worktreeId: string,
  assertStarting: (() => void) | undefined,
  options: TerminalCreateOptions
): Promise<RuntimeTerminalCreate> {
  const terminal = await runtime.parts.launches.createTerminal(`id:${worktreeId}`, {
    ...options,
    surfaceOwner: false,
    onPtySpawnDispatched: assertStarting,
    onBeforeProviderSpawn: assertStarting,
    assertCanCommitPty: assertStarting
  })
  // Stop can also win while the committed pane is being saved or revealed.
  try {
    assertStarting?.()
  } catch (error) {
    const { handle, ptyId, incarnationId } = terminal
    const { records, tabClose } = runtime.parts
    if (
      !terminal.isReattach &&
      ptyId &&
      records.getTerminalPtyIdForHandle(handle) === ptyId &&
      (!incarnationId || records.ptysById.get(ptyId)?.incarnationId === incarnationId)
    ) {
      await tabClose.closeTerminal(handle)
    }
    throw error
  }
  return terminal
}

export async function createExistingWorktreeWorkerTerminal(args: {
  runtime: OrcaRuntimeService
  worktreeId: string
  agent: TuiAgent
  assertStarting?: () => void
  launchPreferences?: AgentLaunchPreferences
  startupPrompt?: string
  onStartupPromptCarry?: (carried: boolean) => void
  title: string
  effects: WorkerEffect[]
  /** Whom the worker's tab is for (`workerTabPerson`): a teammate's joins their own workspace. */
  person: NewChatTabPerson
}): Promise<RuntimeTerminalCreate> {
  // A terminal is its tab. The owner's work always names him, so no one here is a starter who is no
  // teammate of this agent (or a worker chat with no Run): their terminal has nowhere to open.
  if (args.person === 'no-one') {
    throw new OrchestrationError(
      'worker_starter_unknown',
      "This worker's starter doesn't share this agent, so Orca can't open its terminal in the agent's Home. Start it from a chat or terminal of someone the agent is shared with."
    )
  }
  const list = homeTabListOf(args.person, args.worktreeId, args.runtime.bots.list())
  const terminal = await createWorkerTerminal(args.runtime, args.worktreeId, args.assertStarting, {
    ...(list !== 'host' ? { holder: list } : {}),
    // Resolve ids through agent config; cursor alone opens the desktop app, its CLI is cursor-agent.
    startupAgent: args.agent,
    launchSource: 'orchestration',
    suppressStartupUpdatePrompt: true,
    ...(args.startupPrompt ? { startupPrompt: args.startupPrompt } : {}),
    ...(args.onStartupPromptCarry ? { onStartupPromptCarry: args.onStartupPromptCarry } : {}),
    ...(args.launchPreferences ? { launchPreferences: args.launchPreferences } : {}),
    title: args.title
  })
  args.effects.push({
    kind: 'terminal',
    role: 'agent',
    action: 'created',
    id: terminal.handle,
    surface: terminal.surface,
    warning: terminal.warning
  })
  return terminal
}

/** Return structured workers in the terminal authority shape; registry-backed pane/incarnation getters keep requireWorkerAuthority mode-independent. */
export async function createStructuredWorkerSessionForWorktree(args: {
  runtime: OrcaRuntimeService
  worktreeId: string
  agent: TuiAgent
  dispatchId: string
  stoppedBeforeLaunch?: () => boolean
  parentPermission: CoordinatorChatPermission | undefined
  /** `--model`/`--effort`, matching a new chat picked onto that model; without `--model`, overlays the new-chat seed. */
  launchPreferences?: AgentLaunchPreferences
  effects: WorkerEffect[]
  person: NewChatTabPerson
}): Promise<Awaited<ReturnType<typeof createStructuredWorkerSession>>> {
  const settings = args.runtime.requireStore().getSettings()
  const requested = narrowStructuredLaunchSeedOptions(args.launchPreferences)
  const selection = requested?.model
    ? supportedStructuredSeedOptions(
        args.agent,
        structuredLaunchModelSeedOptions(settings, args.agent, {
          ...requested,
          model: requested.model
        })
      )
    : requested
  const support = agentChatPermissionModes(args.agent)
  const inheritedMode = workerChatPermissionMode(args.parentPermission, args.agent, settings)
  // Auto its agent turns out not to offer on this account becomes Ask at first start.
  const options =
    support && inheritedMode !== undefined
      ? {
          ...selection,
          [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: savedChatPermissionMode(support, inheritedMode)
        }
      : selection
  const created = await createStructuredWorkerSession({
    runtime: args.runtime,
    worktreeId: args.worktreeId,
    agent: args.agent,
    dispatchId: args.dispatchId,
    stoppedBeforeLaunch: args.stoppedBeforeLaunch,
    person: args.person,
    ...(options ? { options } : {})
  })
  args.effects.push({
    kind: 'terminal',
    role: 'agent',
    action: 'created',
    id: created.identity.handle,
    sessionId: created.identity.sessionId,
    surface: 'background'
  })
  return created
}

export function applyWaitForSetupOutcome(
  receipt: WorkerSetupReceipt,
  effects: WorkerEffect[],
  wait: { satisfied: boolean; status: string }
): void {
  if (receipt.startupPolicy !== 'wait-for-setup' || receipt.state !== 'running') {
    return
  }
  if (wait.satisfied) {
    receipt.state = 'succeeded'
  } else if (wait.status === 'exited') {
    receipt.state = 'failed'
  } else {
    return
  }
  const setupEffect = effects.find((effect) => effect.kind === 'setup')
  if (setupEffect) {
    setupEffect.state = receipt.state
  }
}

export function monitorWorkerSetup(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  runId: string
  dispatchId: string
  setupReceipt: WorkerSetupReceipt
  setupWaitEnded?: boolean
  effects: WorkerEffect[]
}): void {
  const setupTerminal = args.effects.find(
    (effect) => effect.kind === 'terminal' && effect.role === 'setup' && effect.id
  )
  if (
    !setupTerminal?.id ||
    (args.setupReceipt.startupPolicy !== 'start-immediately' && !args.setupWaitEnded) ||
    args.setupReceipt.state !== 'running'
  ) {
    return
  }
  // A running hook can outlive its worker, including one that timed out before launch.
  void args.runtime.parts.workspaceCreation
    .waitForSetupTerminalCompletion(
      setupTerminal.id,
      undefined,
      args.setupWaitEnded ? 'marker' : 'marker-or-exit'
    )
    .then((completion) => {
      const setupState = completion.exitCode === 0 ? 'succeeded' : 'failed'
      const evidence = args.db.workerStages.updateWorkerSetupEvidence({
        dispatchId: args.dispatchId,
        setupState,
        effects: args.effects.map((effect) =>
          effect.kind === 'setup' ? { ...effect, state: setupState } : effect
        )
      })
      // Why: success needs no action and worker-show already reads setup_state; only failure wakes.
      if (!evidence.changed || setupState === 'succeeded') {
        return
      }
      // Why: a running setup outlives its released worker; closing it then is no news to the coordinator.
      if (completion.exitCode === null && WORKER_SETTLED_STATE_SET.has(evidence.worker.state)) {
        return
      }
      const dispatch = args.db.dispatches.getDispatchContextById(args.dispatchId)
      const message = args.db.messages.insertMessage({
        runId: args.runId,
        from: `dispatch:${args.dispatchId}`,
        to: dispatch ? dispatchReportMailbox(args.db, dispatch) : `run:${args.runId}`,
        subject: `Setup failed for worker ${args.dispatchId}`,
        type: 'status',
        priority: 'high',
        payload: JSON.stringify({
          dispatchId: args.dispatchId,
          setupState,
          terminalHandle: setupTerminal.id
        })
      })
      args.runtime.notifyMessageArrived(message.to_handle, message.type)
    })
    .catch(() => undefined)
}

export function createWorkerTerminalBinder(args: {
  runtime: OrcaRuntimeService
  setupStage: {
    db: OrchestrationDb
    dispatchId: string
    worktreeId: string
    terminalHandle: string
    setup: WorkerSetupReceipt
    effects: WorkerEffect[]
  }
  authority:
    | {
        readonly paneKey: string | null
        readonly processIncarnation: string | null
        readonly launchTokenHash?: string
        readonly hostScope?: string
      }
    | undefined
  external: boolean
  sleptProcessIncarnation: string | null | undefined
  retained: { assertStarting: (dispatchId: string) => void } | undefined
  /** The process a reused terminal ran when this start took it; only that one may be bound. */
  reusedProcess?: AgentPromptExpectedBinding
}): () => void {
  const { db, dispatchId, worktreeId, terminalHandle, setup, effects } = args.setupStage
  let bound = false
  return () => {
    if (bound) {
      return
    }
    if (args.reusedProcess) {
      args.runtime.parts.input.assertTerminalPromptBinding(terminalHandle, args.reusedProcess)
    }
    if (args.retained) {
      args.retained.assertStarting(dispatchId)
    } else {
      db.workerAuthority.prepareStartingWorkerAuthority({
        dispatchId,
        handle: terminalHandle,
        ...(args.authority ?? requireWorkerAuthority(args.runtime, terminalHandle)),
        worktreeId,
        effects,
        setupState: setup.state,
        // A reused terminal is taken as its brief is typed: a restart from here on may have cut that.
        stage: args.reusedProcess && 'dispatch_input',
        terminalOwnership: args.external ? 'external' : 'created',
        sleptProcessIncarnation: args.sleptProcessIncarnation
      })
    }
    bound = true
  }
}

/** Only an explicit unknown is one: a local start runs in this process, so its errors are known failures. */
export function isUnknownWorkerStartOutcome(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'operation_unknown'
  )
}
