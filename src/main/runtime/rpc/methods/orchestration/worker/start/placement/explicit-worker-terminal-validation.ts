import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { refuseUnmatchedWorkerSelector } from '../worker-start-selector-refusal'
import { isPeerCaller } from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import { isStructuredWorkerHandle } from '../../../../../../../../shared/orchestration/workers/structured-worker-handle'
import type {
  OrchestrationPartyIdentity as OrchestrationCallerIdentity,
  OrchestrationPartyIdentity as OrchestrationParty
} from '../../../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { OrcaSessionId } from '../../../../../../../../shared/agent-session/identity/orca-session-address'
import { formatOrcaSessionAddress } from '../../../../../../../../shared/agent-session/identity/orca-session-address'
import { isShellProcess } from '../../../../../../../../shared/agent-status/process/shell-process-detection'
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
  // A paired Orca's coordinator has no terminal here either; its address is its handle.
  const coordinatorHandle =
    coordinator?.terminalHandle === null || isPeerCaller(coordinator)
      ? coordinator.address
      : isStructuredWorkerHandle(from)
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
    throw worktreeMismatchError(
      `Terminal ${terminal}`,
      terminal,
      explicitTerminal.worktreeId,
      resolvedWorktreeId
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
      throw agentNotRecognizedError(
        terminal,
        explicitTerminal.worktreeId,
        inspected?.foregroundProcess ?? null
      )
    }
  }
}

function worktreeMismatchError(
  subject: string,
  terminal: string,
  terminalWorktreeId: string,
  requestedWorktreeId: string | undefined
): OrchestrationError {
  return new OrchestrationError(
    'terminal_worktree_mismatch',
    `${subject} does not belong to worktree ${requestedWorktreeId}; it is in worktree ${terminalWorktreeId}.`,
    {
      terminal,
      terminalWorktreeId,
      requestedWorktreeId,
      nextSteps: [
        `To use --terminal ${terminal}, start in its workspace: pass --worktree id:${terminalWorktreeId} instead.`,
        `To start in worktree ${requestedWorktreeId}, omit --terminal and pass --agent <agent>; worker-start launches a new worker there.`
      ]
    }
  )
}

function agentNotRecognizedError(
  terminal: string,
  worktreeId: string,
  foregroundProcess: string | null
): OrchestrationError {
  const idleShell = foregroundProcess !== null && isShellProcess(foregroundProcess)
  const evidence =
    foregroundProcess === null
      ? 'Orca could not read its foreground process'
      : idleShell
        ? `its foreground process is the shell ${foregroundProcess}, so the agent there exited or never started`
        : `its foreground process, ${foregroundProcess}, is not an agent CLI Orca recognizes`
  const newWorker = `omit --terminal and pass --worktree id:${worktreeId} --agent <agent> to start the worker in a new terminal in the same workspace`
  return new OrchestrationError(
    'agent_unconfigured',
    `Terminal ${terminal} is not running a recognized agent; ${evidence}.`,
    {
      terminal,
      foregroundProcess,
      nextSteps: idleShell
        ? [
            `To start fresh, ${newWorker}.`,
            `To keep that terminal, start an agent CLI in it, let it finish launching, then retry with --terminal ${terminal}.`
          ]
        : [
            `Check what is running there with orca terminal read --terminal ${terminal} --json.`,
            `If no agent is running, ${newWorker}.`
          ]
    }
  )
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
}): Promise<void> {
  const chat = chatAssigneeOf(args.terminal)
  await (chat
    ? assertExplicitWorkerChatUsable({ ...args, chat })
    : assertExplicitWorkerTerminalUsable({ ...args, terminal: args.terminal.address }))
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
    const address = formatOrcaSessionAddress(args.chat)
    throw worktreeMismatchError(
      address,
      address,
      session.location.workspaceId,
      args.resolvedWorktreeId
    )
  }
}
