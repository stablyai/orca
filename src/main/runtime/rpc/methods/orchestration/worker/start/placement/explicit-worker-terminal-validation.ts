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
import {
  describeTerminalExitCause,
  isUnobservedTerminalExit
} from '../../../../../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  isClientOnlyUnverifiableInspection,
  type TerminalProcessInspection
} from '../../../../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { RuntimeTerminalSummary } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  admitChatAssignee,
  chatAssigneeOf,
  refuseChatSelfAssignment
} from '../../../chat-assignee-admission'

function buildExplicitWorktreeMismatchError(args: {
  subject: string
  terminal: string
  actualWorktreeId: string | null | undefined
  expectedWorktreeId: string | undefined
}): OrchestrationError {
  const actual = args.actualWorktreeId || null
  const expectedId = args.expectedWorktreeId || null
  const expected = expectedId ?? 'the requested worktree'
  const message = actual
    ? `${args.subject} belongs to worktree ${actual}, not ${expected}.`
    : `${args.subject} is not in worktree ${expected}.`
  return new OrchestrationError('terminal_worktree_mismatch', message, {
    terminal: args.terminal,
    worktreeId: actual,
    expectedWorktreeId: expectedId,
    nextSteps: [
      ...(actual
        ? [`To reuse ${args.terminal}, omit --worktree or pass --worktree id:${actual}.`]
        : []),
      ...(expectedId
        ? [
            `To start a new worker in ${expectedId}, omit --terminal and pass --worktree id:${expectedId} --agent <agent>.`
          ]
        : [
            actual
              ? 'Or omit --terminal and pass --agent <agent> to start a new worker.'
              : 'Omit --terminal and pass --agent <agent> to start a new worker.'
          ])
    ]
  })
}

function buildExplicitTerminalAgentUnconfiguredError(
  terminal: string,
  explicitTerminal: Pick<RuntimeTerminalSummary, 'worktreeId' | 'ptyId' | 'exitCause' | 'verdict'>,
  inspected: TerminalProcessInspection | null
): OrchestrationError {
  const newWorkerHint = explicitTerminal.worktreeId
    ? `omit --terminal and pass --worktree id:${explicitTerminal.worktreeId} --agent <agent>`
    : 'omit --terminal and pass --agent <agent>'
  const retrySteps = [
    `Start a recognized agent CLI in ${terminal} and wait for it to finish launching, then retry.`,
    `Or ${newWorkerHint} to start a new worker.`
  ]
  const baseData = { terminal, worktreeId: explicitTerminal.worktreeId }
  const hostInspection =
    inspected && !isClientOnlyUnverifiableInspection(inspected) ? inspected : null
  const hostEvidence = hostInspection?.foregroundProcessEvidence

  if (explicitTerminal.exitCause && !isUnobservedTerminalExit(explicitTerminal.exitCause)) {
    const detail = describeTerminalExitCause(explicitTerminal.exitCause)
    return new OrchestrationError(
      'agent_unconfigured',
      `Terminal ${terminal} is not running a recognized agent (${detail}).`,
      {
        ...baseData,
        observation: 'exited',
        exitCause: explicitTerminal.exitCause,
        nextSteps: retrySteps
      }
    )
  }
  if (hostEvidence?.verdict === 'exited') {
    const { reason } = hostEvidence
    return new OrchestrationError(
      'agent_unconfigured',
      `Terminal ${terminal} is not running a recognized agent (process exited: ${reason}).`,
      { ...baseData, observation: 'exited', reason, nextSteps: retrySteps }
    )
  }
  if (explicitTerminal.verdict === 'exited') {
    return new OrchestrationError(
      'agent_unconfigured',
      `Terminal ${terminal} is not running a recognized agent (its PTY has exited).`,
      { ...baseData, observation: 'exited', nextSteps: retrySteps }
    )
  }
  if (hostInspection?.foregroundProcess && hostEvidence?.verdict !== 'unverifiable') {
    const { foregroundProcess } = hostInspection
    const label =
      hostInspection.idleShellProven === true
        ? `idle shell: ${foregroundProcess}`
        : `foreground process: ${foregroundProcess}`
    return new OrchestrationError(
      'agent_unconfigured',
      `Terminal ${terminal} is not running a recognized agent (${label}).`,
      {
        ...baseData,
        observation: 'unrecognized_foreground',
        foregroundProcess,
        nextSteps: retrySteps
      }
    )
  }
  const unobservedExitCause =
    explicitTerminal.exitCause && isUnobservedTerminalExit(explicitTerminal.exitCause)
      ? explicitTerminal.exitCause
      : null
  const hasNonGoneUnverifiableProbe =
    inspected !== null &&
    isClientOnlyUnverifiableInspection(inspected) &&
    inspected.reason !== 'terminal_gone'
  if (
    explicitTerminal.ptyId === null &&
    explicitTerminal.verdict !== 'unverifiable' &&
    !unobservedExitCause &&
    !hasNonGoneUnverifiableProbe &&
    hostEvidence?.verdict !== 'unverifiable'
  ) {
    return new OrchestrationError(
      'agent_unconfigured',
      `Terminal ${terminal} is not running a recognized agent (no live PTY is attached).`,
      {
        ...baseData,
        observation: 'no_live_pty',
        nextSteps: [
          `Run \`orca terminal show --terminal ${terminal} --json\` to inspect the terminal.`,
          `Or ${newWorkerHint} to start a new worker.`
        ]
      }
    )
  }
  const reason = unobservedExitCause
    ? describeTerminalExitCause(unobservedExitCause)
    : inspected && isClientOnlyUnverifiableInspection(inspected)
      ? inspected.reason
      : hostEvidence?.verdict === 'unverifiable'
        ? hostEvidence.reason
        : explicitTerminal.verdict === 'unverifiable'
          ? 'terminal liveness is unverifiable'
          : 'foreground process could not be verified'
  return new OrchestrationError(
    'agent_unconfigured',
    `Terminal ${terminal} could not be verified as running a recognized agent (${reason}).`,
    {
      ...baseData,
      observation: 'unverifiable',
      reason,
      ...(explicitTerminal.exitCause ? { exitCause: explicitTerminal.exitCause } : {}),
      nextSteps: [
        `Inspect the terminal before starting a replacement: run \`orca terminal show --terminal ${terminal} --json\`.`,
        `Only after confirming no live agent is running there, start a recognized agent CLI in ${terminal} or ${newWorkerHint}.`
      ]
    }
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
    throw buildExplicitWorktreeMismatchError({
      subject: `Terminal ${terminal}`,
      terminal,
      actualWorktreeId: explicitTerminal.worktreeId,
      expectedWorktreeId: resolvedWorktreeId
    })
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
      throw buildExplicitTerminalAgentUnconfiguredError(terminal, explicitTerminal, inspected)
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
    const chatAddress = formatOrcaSessionAddress(args.chat)
    throw buildExplicitWorktreeMismatchError({
      subject: chatAddress,
      terminal: chatAddress,
      actualWorktreeId: session.location.workspaceId,
      expectedWorktreeId: args.resolvedWorktreeId
    })
  }
}
