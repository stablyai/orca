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
import type { CoordinatorChatPermission } from '../worker-chat-permission'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '../../../../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { supportedStructuredSeedOptions } from '../../../../../../agent-session/installation/structured-agent-runtime-metadata'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { createStructuredWorkerSession } from '../../../structured-workers/orchestration-structured-worker-session'
import { dispatchReportMailbox } from '../../../../../../orchestration/workers/reports/dispatch-report-mailbox'
import { localOrchestrationCliCommand } from '../../../../../../orchestration/workers/launch/orchestration-cli-command'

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

export async function createExistingWorktreeWorkerTerminal(args: {
  runtime: OrcaRuntimeService
  worktreeId: string
  agent: TuiAgent
  /** A named custom agent's own command; it launches this worker instead of the base agent's
   *  Settings command, for this launch only. */
  launchCommand?: string
  launchPreferences?: AgentLaunchPreferences
  startupPrompt?: string
  onStartupPromptCarry?: (carried: boolean) => void
  taskId: string
  /** Structured completion (doubao workers): dispatch identity for the worker_done report env.
   *  Absent (or on non-Windows hosts) the worker ends honestly finished_unverified with no report. */
  reportDispatchId?: string
  /** Env-carrier agents (doubao) carry the task on the launch command, not typed after readiness. */
  startupEnv?: Record<string, string>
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
  const terminal = await args.runtime.createTerminal(`id:${args.worktreeId}`, {
    ...(list !== 'host' ? { holder: list } : {}),
    // Resolve ids through agent config; cursor alone opens the desktop app, its CLI is cursor-agent.
    startupAgent: args.agent,
    launchSource: 'orchestration',
    suppressStartupUpdatePrompt: true,
    ...(args.startupPrompt ? { startupPrompt: args.startupPrompt } : {}),
    ...(args.onStartupPromptCarry ? { onStartupPromptCarry: args.onStartupPromptCarry } : {}),
    ...(args.launchCommand ? { launchCommand: args.launchCommand } : {}),
    // Doubao workers report completion through the production orchestration mail lane; the
    // adapter consumes these (see doubao-worker-adapter.mjs) only after a real CLI exit 0. The
    // identity is the receipt's, not Windows': the adapter runs wherever the launch does.
    ...(args.agent === 'doubao' && args.reportDispatchId
      ? {
          orchestrationReportEnv: {
            ORCA_ORCHESTRATION_REPORT: '1',
            ORCA_ORCHESTRATION_TASK_ID: args.taskId,
            ORCA_ORCHESTRATION_DISPATCH_ID: args.reportDispatchId,
            ORCA_ORCHESTRATION_CLI: localOrchestrationCliCommand()
          }
        }
      : {}),
    ...(args.launchPreferences ? { launchPreferences: args.launchPreferences } : {}),
    ...(args.startupEnv ? { startupEnv: args.startupEnv } : {}),
    title: `worker-${args.taskId}`,
    // Worker creation is background work and must not pull the sidebar away.
    surfaceOwner: false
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
  parentPermission: CoordinatorChatPermission | undefined
  /** `--model`/`--effort`, matching a new chat picked onto that model; without `--model`, overlays the new-chat seed. */
  launchPreferences?: AgentLaunchPreferences
  effects: WorkerEffect[]
  person: NewChatTabPerson
}): Promise<Awaited<ReturnType<typeof createStructuredWorkerSession>>> {
  const requested = narrowStructuredLaunchSeedOptions(args.launchPreferences)
  const selection = requested?.model
    ? supportedStructuredSeedOptions(
        args.agent,
        structuredLaunchModelSeedOptions(args.runtime.requireStore().getSettings(), args.agent, {
          ...requested,
          model: requested.model
        })
      )
    : requested
  const support = agentChatPermissionModes(args.agent)
  const { parentPermission } = args
  // Another agent's own settings say nothing about this one's: it takes the new-chat default.
  const inheritedMode =
    parentPermission?.mode === 'own' && parentPermission.agent !== args.agent
      ? undefined
      : parentPermission?.mode
  // Auto its agent turns out not to offer on this account becomes Ask at start (`autoFallsBackToAsk`).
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
  effects: WorkerEffect[]
}): void {
  const setupTerminal = args.effects.find(
    (effect) => effect.kind === 'terminal' && effect.role === 'setup' && effect.id
  )
  if (
    !setupTerminal?.id ||
    args.setupReceipt.startupPolicy !== 'start-immediately' ||
    args.setupReceipt.state !== 'running'
  ) {
    return
  }
  // Why: setup is intentionally non-gating, but command completion remains durable evidence.
  void args.runtime
    .waitForSetupTerminalCompletion(setupTerminal.id)
    .then((completion) => {
      const setupState = completion.exitCode === 0 ? 'succeeded' : 'failed'
      const evidence = args.db.updateWorkerSetupEvidence({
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
      const dispatch = args.db.getDispatchContextById(args.dispatchId)
      const message = args.db.insertMessage({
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
}): () => void {
  const { db, dispatchId, worktreeId, terminalHandle, setup, effects } = args.setupStage
  let bound = false
  return () => {
    if (bound) {
      return
    }
    if (args.retained) {
      args.retained.assertStarting(dispatchId)
    } else {
      db.prepareStartingWorkerAuthority({
        dispatchId,
        handle: terminalHandle,
        ...(args.authority ?? requireWorkerAuthority(args.runtime, terminalHandle)),
        worktreeId,
        effects,
        setupState: setup.state,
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
