import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { TerminalQueriesPart } from '../../../../../../terminal/query/terminal-queries-part'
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
  describeTerminalExitCause,
  isUnobservedTerminalExit
} from '../../../../../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { TerminalProcessInspection } from '../../../../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { RuntimeTerminalSummary } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  admitChatAssignee,
  chatAssigneeOf,
  refuseChatSelfAssignment
} from '../../../chat-assignee-admission'

function buildExplicitWorktreeMismatchError(args: {
  subject: string
  terminal: string
  actualWorktreeId: string
  expectedWorktreeId: string | undefined
}): OrchestrationError {
  const { subject, terminal, actualWorktreeId: actual, expectedWorktreeId: expected } = args
  return new OrchestrationError(
    'terminal_worktree_mismatch',
    actual
      ? `${subject} belongs to worktree ${actual}, not ${expected}.`
      : `${subject} is not in worktree ${expected}.`,
    {
      terminal,
      worktreeId: actual || null,
      expectedWorktreeId: expected,
      nextSteps: [
        ...(actual
          ? [`To reuse ${terminal}, omit --worktree or pass --worktree id:${actual}.`]
          : []),
        `To start a new worker in ${expected}, omit --terminal and pass --worktree id:${expected} --agent <agent>.`
      ]
    }
  )
}

type AgentlessTerminal = {
  observation: 'exited' | 'unrecognized' | 'unverifiable'
  reason: string
}

function classifyAgentlessTerminal(
  { exitCause, verdict }: RuntimeTerminalSummary,
  inspected: TerminalProcessInspection | null
): AgentlessTerminal {
  const evidence = inspected?.foregroundProcessEvidence
  const foreground = inspected?.foregroundProcess
  if (exitCause && !isUnobservedTerminalExit(exitCause)) {
    return { observation: 'exited', reason: describeTerminalExitCause(exitCause) }
  }
  if (evidence?.verdict === 'exited') {
    return { observation: 'exited', reason: evidence.reason }
  }
  if (verdict === 'exited') {
    return { observation: 'exited', reason: 'its PTY has exited' }
  }
  if (evidence?.verdict === 'live' || inspected?.idleShellProven) {
    return {
      observation: 'unrecognized',
      // POSIX hosts leave the name null when only the shell is in front.
      reason: foreground ? `foreground process: ${foreground}` : 'no agent process is in front'
    }
  }
  if (exitCause) {
    return { observation: 'unverifiable', reason: describeTerminalExitCause(exitCause) }
  }
  // Windows hosts confirm the name but always lack this evidence, so it does not mean the read failed.
  const failedRead =
    evidence?.reason === 'windows_ssh_foreground_unavailable' ? undefined : evidence?.reason
  const unverifiable = inspected?.reason ?? failedRead
  if (unverifiable || verdict === 'unverifiable' || !foreground) {
    return {
      observation: 'unverifiable',
      reason: unverifiable ?? 'its foreground process could not be read'
    }
  }
  return { observation: 'unrecognized', reason: `foreground process: ${foreground}` }
}

function buildExplicitTerminalAgentUnconfiguredError(
  terminal: string,
  summary: RuntimeTerminalSummary,
  inspected: TerminalProcessInspection | null
): OrchestrationError {
  const { observation, reason } = classifyAgentlessTerminal(summary, inspected)
  const { worktreeId } = summary
  const placeNewWorker = `omit --terminal and pass --worktree id:${worktreeId} --agent <agent>`
  const nextSteps = {
    exited: [`To start a new worker, ${placeNewWorker}.`],
    unrecognized: [
      `Start a recognized agent CLI in ${terminal} and wait for it to finish launching, then retry.`,
      `Or ${placeNewWorker} to start a new worker.`
    ],
    unverifiable: [
      `Inspect the terminal before starting a replacement: run \`orca terminal show --terminal ${terminal} --json\`.`,
      `Only after confirming no live agent is running there, start a recognized agent CLI in ${terminal} or ${placeNewWorker}.`
    ]
  }[observation]
  const finding =
    observation === 'unverifiable'
      ? 'could not be verified as running a recognized agent'
      : 'is not running a recognized agent'
  return new OrchestrationError(
    'agent_unconfigured',
    `Terminal ${terminal} ${finding} (${reason}).`,
    { terminal, worktreeId, observation, reason, nextSteps }
  )
}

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
    () => runtime.parts.queries.showTerminal(terminal)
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
              runtime.parts.queries.showTerminal(from)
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
    throw buildExplicitWorktreeMismatchError({
      subject: `Terminal ${terminal}`,
      terminal,
      actualWorktreeId: explicitTerminal.worktreeId,
      expectedWorktreeId: resolvedWorktreeId
    })
  }
  if (!(await runtime.parts.agents.isTerminalRunningAgent(terminal))) {
    // A cached shell foreground can outlive agent startup; confirm before refusing reuse.
    const inspected = await runtime.parts.queries
      .inspectTerminalProcess(terminal, {
        ...(explicitTerminal.incarnationId
          ? { expectedIncarnationId: explicitTerminal.incarnationId }
          : {}),
        scanChildProcesses: true
      })
      .catch(() => null)
    if (
      !inspected?.foregroundProcess ||
      !(await runtime.parts.agents.isTerminalRunningAgent(terminal, {
        foregroundProcess: inspected.foregroundProcess,
        retryForegroundWrappers: false
      }))
    ) {
      throw buildExplicitTerminalAgentUnconfiguredError(terminal, explicitTerminal, inspected)
    }
  }
}

/** `--terminal` without `--worktree` starts where that terminal or chat already is, not in the caller's workspace. */
export async function explicitWorkerWorkspace(
  runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'> & {
    parts: { queries: Pick<TerminalQueriesPart, 'showTerminal'> }
  },
  db: OrchestrationDb,
  terminal: OrchestrationParty | '' | undefined,
  origin: string | undefined
): Promise<string> {
  if (!terminal) {
    return 'current'
  }
  const chat = chatAssigneeOf(terminal)
  const workspaceId = chat
    ? (await admitChatAssignee(runtime, chat, db, { terminal: terminal.address, origin })).location
        .workspaceId
    : (
        await refuseUnmatchedWorkerSelector({ flag: '--terminal', value: terminal.address }, () =>
          runtime.parts.queries.showTerminal(terminal.address)
        )
      ).worktreeId
  return workspaceId ? `id:${workspaceId}` : 'current'
}

/** A `--terminal` party: a terminal pane, or a chat named by its Orca session ID. */
export async function assertExplicitWorkerUsable(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  terminal: OrchestrationParty
  origin: string | undefined
  from: string
  coordinator: OrchestrationCallerIdentity | null
  resolvedWorktreeId: string | undefined
  senderGrantRunId?: string
}): Promise<void> {
  const chat = chatAssigneeOf(args.terminal)
  if (args.senderGrantRunId) {
    refuseGrantedRunCoordinator(args.runtime, args.db, args.terminal)
  }
  await (chat
    ? assertExplicitWorkerChatUsable({ ...args, chat })
    : assertExplicitWorkerTerminalUsable({ ...args, terminal: args.terminal.address }))
}

/** A grant covers one Run's workers, so a granted sender cannot assign a Dispatch to any Run's coordinator. */
export function refuseGrantedRunCoordinator(
  runtime: Pick<OrcaRuntimeService, 'getTerminalPaneKey'>,
  db: OrchestrationDb,
  terminal: OrchestrationParty
): void {
  const chat = chatAssigneeOf(terminal)
  const target = chat
    ? { orcaSessionId: chat, paneKey: null, terminalHandle: null }
    : {
        // A structured worker's handle carries its chat's session, which may coordinate too.
        orcaSessionId: terminal.orcaSessionId,
        paneKey: terminal.paneKey ?? runtime.getTerminalPaneKey(terminal.address),
        terminalHandle: terminal.address
      }
  const [coordinated] = db.runs.runsBoundToCoordinator(target)
  if (coordinated) {
    throw new OrchestrationError(
      'terminal_is_coordinator',
      `${terminal.address} coordinates Run ${coordinated.id}. Pass --terminal for a different agent, or omit it so worker-start creates one.`
    )
  }
}

/** The paired host cannot tell whether a terminal it owns coordinates a Run, so a sender never reuses one there. */
export function refuseGrantedRemoteTerminal(
  senderGrantRunId: string | undefined,
  terminal: string | undefined
): void {
  if (senderGrantRunId && terminal) {
    throw new OrchestrationError(
      'invalid_argument',
      'A Run sender cannot reuse a terminal on a paired Orca; omit --terminal. No effects were applied.',
      { effectsApplied: false }
    )
  }
}

/** The same refusals for a chat named by its Orca session ID: itself, unreachable, another worktree. */
async function assertExplicitWorkerChatUsable(args: {
  runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'>
  db: OrchestrationDb
  chat: OrcaSessionId
  terminal: OrchestrationParty
  origin: string | undefined
  coordinator: OrchestrationCallerIdentity | null
  resolvedWorktreeId: string | undefined
}): Promise<void> {
  refuseChatSelfAssignment({
    sessionId: args.chat,
    coordinatorSessionId: args.coordinator?.orcaSessionId,
    remedy: 'Pass --terminal for a different agent, or omit it so worker-start creates one.'
  })
  const session = await admitChatAssignee(args.runtime, args.chat, args.db, {
    terminal: args.terminal.address,
    origin: args.origin
  })
  if (session.location.workspaceId !== args.resolvedWorktreeId) {
    const chatAddress = formatOrcaSessionAddress(args.chat)
    throw buildExplicitWorktreeMismatchError({
      subject: chatAddress,
      terminal: chatAddress,
      actualWorktreeId: session.location.workspaceId,
      expectedWorktreeId: args.resolvedWorktreeId
    })
  }
}
