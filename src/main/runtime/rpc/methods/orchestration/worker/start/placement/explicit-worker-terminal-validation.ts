import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { refuseUnmatchedWorkerSelector } from '../worker-start-selector-refusal'
import { isPeerCaller } from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import { headlessCoordinatorKey } from '../../../../../../orchestration/addressing/headless-coordinator-key'
import { isStructuredWorkerHandle } from '../../../../../../../../shared/orchestration/workers/structured-worker-handle'
import type {
  OrchestrationPartyIdentity as OrchestrationCallerIdentity,
  OrchestrationPartyIdentity as OrchestrationParty
} from '../../../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { OrcaSessionId } from '../../../../../../../../shared/agent-session/identity/orca-session-address'
import { formatOrcaSessionAddress } from '../../../../../../../../shared/agent-session/identity/orca-session-address'
import {
  admitChatAssignee,
  chatAssigneeOf,
  refuseChatSelfAssignment
} from '../../../chat-assignee-admission'

/** Before any effects, refuse coordinator self-assignment, foreign-workspace panes and terminals without agents. */
export async function assertExplicitWorkerTerminalUsable(args: {
  runtime: OrcaRuntimeService
  terminal: string
  from: string
  coordinator: OrchestrationCallerIdentity | null
  resolvedWorktreeId: string | undefined
}): Promise<void> {
  const { runtime, terminal, from, coordinator, resolvedWorktreeId } = args
  const explicitTerminal = await refuseUnmatchedWorkerSelector(
    { flag: '--terminal', value: terminal },
    () => runtime.showTerminal(terminal)
  )
  const targetPane = runtime.getTerminalPaneKey(terminal)
  const callerPane = coordinator?.paneKey ?? runtime.getTerminalPaneKey(from)
  // Structured coordinators may have no showable terminal; compare their handle/pane identity, or session address for handle-less callers.
  // A paired Orca's coordinator and a headless bot:<name> caller have no terminal here either.
  const coordinatorHandle =
    coordinator?.terminalHandle === null || isPeerCaller(coordinator)
      ? coordinator.address
      : isStructuredWorkerHandle(from) || headlessCoordinatorKey(from)
        ? from
        : (
            await refuseUnmatchedWorkerSelector({ flag: '--from', value: from }, () =>
              runtime.showTerminal(from)
            )
          ).handle
  if (
    explicitTerminal.handle === coordinatorHandle ||
    (targetPane !== null && targetPane === callerPane)
  ) {
    throw new OrchestrationError(
      'terminal_is_coordinator',
      `Terminal ${terminal} is this coordinator's own terminal. Pass --terminal for a different agent pane, or omit it so worker-start creates one.`
    )
  }
  if (explicitTerminal.worktreeId !== resolvedWorktreeId) {
    throw new OrchestrationError(
      'terminal_worktree_mismatch',
      `Terminal ${terminal} does not belong to worktree ${resolvedWorktreeId}.`
    )
  }
  if (!(await runtime.isTerminalRunningAgent(terminal))) {
    // A cached shell foreground can outlive agent startup; confirm before refusing reuse.
    const inspected =
      typeof runtime.inspectTerminalProcess === 'function'
        ? await runtime
            .inspectTerminalProcess(terminal, {
              ...(explicitTerminal.incarnationId
                ? { expectedIncarnationId: explicitTerminal.incarnationId }
                : {}),
              scanChildProcesses: true
            })
            .catch(() => null)
        : null
    if (
      !inspected?.foregroundProcess ||
      !(await runtime.isTerminalRunningAgent(terminal, {
        foregroundProcess: inspected.foregroundProcess,
        retryForegroundWrappers: false
      }))
    ) {
      throw new OrchestrationError(
        'agent_unconfigured',
        `Terminal ${terminal} is not running a recognized agent.`
      )
    }
  }
}

/** `--terminal` without `--worktree` starts where that terminal or chat already is, not in the caller's workspace. */
export async function explicitWorkerWorkspace(
  runtime: Pick<OrcaRuntimeService, 'showTerminal' | 'ensureStructuredAgentSessionHost'>,
  db: OrchestrationDb,
  terminal: OrchestrationParty | '' | undefined
): Promise<string> {
  if (!terminal) {
    return 'current'
  }
  const chat = chatAssigneeOf(terminal)
  const workspaceId = chat
    ? (await admitChatAssignee(runtime, chat, db)).location.workspaceId
    : (
        await refuseUnmatchedWorkerSelector({ flag: '--terminal', value: terminal.address }, () =>
          runtime.showTerminal(terminal.address)
        )
      ).worktreeId
  return workspaceId ? `id:${workspaceId}` : 'current'
}

/** A `--terminal` party: a terminal pane, or a chat named by its Orca session ID. */
export async function assertExplicitWorkerUsable(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  terminal: OrchestrationParty
  from: string
  coordinator: OrchestrationCallerIdentity | null
  resolvedWorktreeId: string | undefined
  senderGrantRunId?: string
}): Promise<void> {
  const chat = chatAssigneeOf(args.terminal)
  if (args.senderGrantRunId) {
    refuseGrantedRunCoordinator(args.runtime, args.db, args.terminal, args.senderGrantRunId)
  }
  await (chat
    ? assertExplicitWorkerChatUsable({ ...args, chat })
    : assertExplicitWorkerTerminalUsable({ ...args, terminal: args.terminal.address }))
}

/** A granted sender acts beside the Run's coordinators, so it cannot assign one of them a Dispatch. */
export function refuseGrantedRunCoordinator(
  runtime: Pick<OrcaRuntimeService, 'getTerminalPaneKey'>,
  db: OrchestrationDb,
  terminal: OrchestrationParty,
  runId: string
): void {
  const chat = chatAssigneeOf(terminal)
  const target = chat
    ? { orcaSessionId: chat, paneKey: null, terminalHandle: null }
    : {
        orcaSessionId: null,
        paneKey: runtime.getTerminalPaneKey(terminal.address),
        terminalHandle: terminal.address
      }
  if (db.runsBoundToCoordinator(target).some((run) => run.id === runId)) {
    throw new OrchestrationError(
      'terminal_is_coordinator',
      `${terminal.address} coordinates Run ${runId}. Pass --terminal for a different agent, or omit it so worker-start creates one.`
    )
  }
}

/** The same refusals for a chat named by its Orca session ID: itself, unreachable, another worktree. */
async function assertExplicitWorkerChatUsable(args: {
  runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'>
  db: OrchestrationDb
  chat: OrcaSessionId
  coordinator: OrchestrationCallerIdentity | null
  resolvedWorktreeId: string | undefined
}): Promise<void> {
  refuseChatSelfAssignment({
    sessionId: args.chat,
    coordinatorSessionId: args.coordinator?.orcaSessionId,
    remedy: 'Pass --terminal for a different agent, or omit it so worker-start creates one.'
  })
  const session = await admitChatAssignee(args.runtime, args.chat, args.db)
  if (session.location.workspaceId !== args.resolvedWorktreeId) {
    throw new OrchestrationError(
      'terminal_worktree_mismatch',
      `${formatOrcaSessionAddress(args.chat)} does not belong to worktree ${args.resolvedWorktreeId}.`
    )
  }
}
