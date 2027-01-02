// A pane's own agent launch (pty:spawn, or a window tab main starts): tracked, closable, one verdict.
import { AgentLaunch } from '../../shared/rpc-contract/agent-launch/agent-launch-params'
import { toAgentLaunchPreferences } from '../../shared/agent-launch/choices/agent-launch-preferences'
import { agentPermissionHasTerminalChoice } from '../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { hasClosedTerminalTabRecord } from '../../shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import { AgentLaunchTabClosedError } from '../../shared/agent-launch/contracts/agent-launch-tab-closed'
import {
  readTerminalStartFailure,
  type TerminalStartFailure
} from '../../shared/terminal/pty/lifecycle/terminal-start-failure'
import {
  AGENT_LAUNCH_PANE_REFUSED_CODE,
  type AgentLaunchPaneAddress,
  type AgentLaunchPaneVerdict
} from '../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import type { AgentLaunchRuntime } from '../../shared/agent-launch/startup/agent-launch-runtime'
import type { SessionOptionValue } from '../../shared/native-chat/input/native-chat-session-options'
import {
  trackRunningAgentLaunchPane,
  type RunningAgentLaunchPane
} from './agent-launch-pane-attachment'
import { resolveUnlaunchedIntent } from '../runtime/rpc/methods/agent-launch/agent-launch-intent-resolution'
import { agentLaunchFailureCode } from '../runtime/rpc/methods/agent-launch/agent-launch-failure-code'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { TerminalCreateOptions } from '../runtime/terminal/launch/terminal-create-options'
import type { Store } from '../persistence/loading-store/store'
import { toError } from '#shared/errors/to-error'

export type PaneAgentLaunch = {
  runtime: OrcaRuntimeService
  address: AgentLaunchPaneAddress
  paneKey: string
  running: RunningAgentLaunchPane
  /** The plan chooses the PTY execution shell. */
  launchRuntime?: AgentLaunchRuntime
  /** After provider dispatch, a failure cannot prove that nothing ran. */
  dispatched: boolean
  returnLaunchFailure?: boolean
  refuseIfClosed: () => void
}

type StartedPane = { started: true; ptyId?: string | null; incarnationId?: string | null }

export type PaneAgentLaunchEnd =
  | StartedPane
  | { exitedDuringStart: true; terminalStartFailure?: TerminalStartFailure }
  | { error: unknown }

type SessionReader = { getWorkspaceSession?: Store['getWorkspaceSession'] }

function closedInSession(store: SessionReader | undefined, paneKey: string): boolean {
  const pane = parsePaneKey(paneKey)
  const session = store?.getWorkspaceSession?.()
  return Boolean(
    pane &&
    session &&
    (session.terminalSurfaceTombstonesByPaneKey?.[paneKey] ||
      hasClosedTerminalTabRecord(session.closedTerminalTabTombstonesByTabId, pane.tabId))
  )
}

/**
 * Tracks the pane's launch (so a pane that mounts at once waits for it) and resolves the planner
 * inputs. Throws `agent_launch_request_invalid` for a request no pane launch can run.
 */
export async function beginPaneAgentLaunch(args: {
  runtime: OrcaRuntimeService | undefined
  store: SessionReader | undefined
  worktreeId: string | undefined
  paneKey: string | null
  request: unknown
  /** Set once tracking began, before the plan: a plan failure still reports its verdict. */
  onTracked: (launch: PaneAgentLaunch) => void
}): Promise<{
  launch: PaneAgentLaunch
  worktree: string
  options: TerminalCreateOptions
  sessionOptions?: Readonly<Record<string, SessionOptionValue>>
}> {
  const { runtime, worktreeId, paneKey } = args
  const pane = paneKey ? parsePaneKey(paneKey) : null
  const request = typeof args.request === 'object' ? args.request : null
  const launch =
    request && 'launch' in request && typeof request.launch === 'object'
      ? request.launch
      : undefined
  const params = AgentLaunch.safeParse({ ...launch, paneKey })
  const suppressStartupUpdatePrompt =
    request !== null &&
    'suppressStartupUpdatePrompt' in request &&
    request.suppressStartupUpdatePrompt === true
  if (
    !runtime ||
    !paneKey ||
    !pane ||
    !worktreeId ||
    !params.success ||
    params.data.reuseTerminal ||
    (params.data.prompt &&
      (params.data.prompt.delivery !== 'submit' ||
        !request ||
        !('startupPromptCarry' in request) ||
        request.startupPromptCarry !== 'force-line'))
  ) {
    throw new Error('agent_launch_request_invalid')
  }
  const running = trackRunningAgentLaunchPane({ worktreeId, paneKey })
  const tracked: PaneAgentLaunch = {
    runtime,
    address: { worktreeId, tabId: pane.tabId, leafId: pane.leafId },
    paneKey,
    running,
    dispatched: false,
    returnLaunchFailure:
      request !== null && 'returnLaunchFailure' in request && request.returnLaunchFailure === true,
    refuseIfClosed: () => {
      if (running.closedByUser() || closedInSession(args.store, paneKey)) {
        throw new AgentLaunchTabClosedError()
      }
    }
  }
  args.onTracked(tracked)
  const { intent } = await resolveUnlaunchedIntent(params.data, runtime, null, {
    terminalOnly: true
  })
  if (intent.target.kind !== 'existing') {
    throw new Error('agent_launch_request_invalid')
  }
  const launchPreferences = toAgentLaunchPreferences(intent.sessionOptions, intent.agent)
  // Only agents without a terminal permission: elsewhere a saved Ask must still beat Settings.
  const sessionOptions =
    intent.sessionOptions &&
    Object.fromEntries(
      Object.entries(intent.sessionOptions).filter(
        ([key]) =>
          (key !== 'permissionMode' && key !== 'mode') ||
          agentPermissionHasTerminalChoice(intent.agent, 'own')
      )
    )
  return {
    launch: tracked,
    worktree: intent.target.worktree,
    options: {
      startupAgent: intent.agent,
      ...(intent.agentArgs !== undefined ? { agentArgs: intent.agentArgs } : {}),
      ...(request && 'extraAgentArgs' in request && typeof request.extraAgentArgs === 'string'
        ? { extraAgentArgs: request.extraAgentArgs }
        : {}),
      ...(intent.prompt
        ? {
            startupPrompt: intent.prompt.text,
            startupPromptCarry: 'force-line' as const,
            startupPromptDelivery: 'auto-submit' as const
          }
        : {}),
      ...(launchPreferences ? { launchPreferences } : {}),
      ...(intent.launchSource ? { launchSource: intent.launchSource } : {}),
      ...(intent.cwd ? { cwd: intent.cwd } : {}),
      ...(suppressStartupUpdatePrompt ? { suppressStartupUpdatePrompt } : {})
    },
    ...(sessionOptions ? { sessionOptions } : {})
  }
}

function finish(launch: PaneAgentLaunch, verdict: AgentLaunchPaneVerdict): void {
  launch.running.finish(verdict)
  launch.runtime.parts.window.reportAgentLaunchPaneVerdict(launch.address, verdict)
}

/** Ends the pane's launch once; returns the error its start throws, if it failed. */
export function endPaneAgentLaunch(
  launch: PaneAgentLaunch | null,
  end: PaneAgentLaunchEnd
): Error | null {
  if (!launch) {
    return null
  }
  if ('exitedDuringStart' in end) {
    finish(launch, {
      kind: 'not-started',
      code: 'agent_session_exited_during_start',
      ...diagnosticFields(end.terminalStartFailure)
    })
    return null
  }
  const closed = launch.running.closedByUser()
  if ('started' in end) {
    if (closed) {
      stopClosed(launch, end)
    } else {
      finish(launch, { kind: 'proceed' })
    }
    return null
  }
  if (closed || end.error instanceof AgentLaunchTabClosedError) {
    stopClosed(launch)
    return toError(end.error)
  }
  finish(
    launch,
    // The provider may have started it before its answer was lost.
    launch.dispatched
      ? { kind: 'unconfirmed', ...diagnosticFields(readTerminalStartFailure(end.error)) }
      : {
          kind: 'not-started',
          code: agentLaunchFailureCode(end.error),
          ...diagnosticFields(readTerminalStartFailure(end.error))
        }
  )
  return launch.returnLaunchFailure ? toError(end.error) : new Error(AGENT_LAUNCH_PANE_REFUSED_CODE)
}

/** A pane closed during launch must stop any agent that may already have spawned. */
function stopClosed(launch: PaneAgentLaunch, started?: StartedPane): void {
  const { runtime, paneKey } = launch
  const { ptyId, incarnationId } = started ?? {}
  const current = ptyId && runtime.parts.records.getPtyRecordForPaneKey(paneKey)
  const replaced =
    current &&
    (current.ptyId !== ptyId ||
      (current.incarnationId && incarnationId && current.incarnationId !== incarnationId))
  if (!replaced && launch.running.ownsPane()) {
    const handle = runtime.parts.records.getTerminalHandleForPaneKey(paneKey)
    if (handle) {
      void runtime.parts.tabClose.closeTerminal(handle).catch(() => {})
    }
  } else if (ptyId) {
    // A newer launch can own the pane while the original process is still running.
    const { records, ptyHost } = runtime.parts
    const original = records.ptysById.get(ptyId)
    if (
      (current && !replaced) ||
      (incarnationId &&
        original?.connected &&
        original.incarnationId === incarnationId &&
        original.worktreeId === launch.address.worktreeId &&
        records.paneOfPty(original).paneKey === paneKey)
    ) {
      ptyHost.ptyController?.kill(ptyId)
    }
  }
  launch.running.finish({ kind: 'withdrawn' })
}

function diagnosticFields(failure: TerminalStartFailure | undefined): {
  initialOutputDiagnostic?: 'git-bash-console-capacity'
} {
  return failure?.cause.kind === 'exited' && failure.cause.initialOutputDiagnostic
    ? { initialOutputDiagnostic: failure.cause.initialOutputDiagnostic }
    : {}
}
