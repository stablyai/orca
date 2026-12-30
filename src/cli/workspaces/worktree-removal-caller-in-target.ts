import {
  HOSTS_BEFORE,
  isMethodMissing,
  type HostsBefore
} from '#shared/older-versions/hosts-before'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { readCallerPaneKey } from '../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES } from '../../shared/orchestration/orchestration-session-caller-codes'
import type { OrchestrationPartyLocationResult } from '../../shared/orchestration/orchestration-caller-status'
import type {
  RuntimeTerminalResolvePane,
  RuntimeTerminalShow
} from '../../shared/terminal/runtime/runtime-terminal-contracts'
import { worktreeIdsEqual } from '../../shared/worktree/id'
import { createChatCallerEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import { isLaunchedByAnotherRuntime } from '../runtime/connection/runtime-source-fence'
import { RuntimeClientError } from '../runtime/connection/types'

type CallerTerminal = {
  handle: string
  worktreeId: string
  executionHostId?: ExecutionHostId
}

/** The caller's own terminal or agent session, when it belongs to the workspace being removed. */
export type CallerInRemovalTarget =
  | { kind: 'terminal'; handle: string }
  | { kind: 'session'; address: string }

type TerminalShowPayload = {
  terminal: Pick<RuntimeTerminalShow, 'worktreeId' | 'executionHostId'>
}

type TerminalResolvePanePayload = {
  terminal: Pick<
    RuntimeTerminalResolvePane,
    'handle' | 'worktreeId' | 'executionHostId' | 'connected'
  >
}

/** The slice of RuntimeClient this check needs. */
export type CallerTerminalLookupClient = {
  readonly isRemote: boolean
  readonly userDataPath?: string
  call(
    method: 'terminal.show',
    params: { terminal: string }
  ): Promise<{ result: TerminalShowPayload }>
  call(
    method: 'terminal.resolvePane',
    params: { paneKey: string }
  ): Promise<{ result: TerminalResolvePanePayload }>
  call(
    method: 'orchestration.partyLocation',
    params: { address: string }
  ): Promise<{ result: OrchestrationPartyLocationResult }>
}

type RemovalTarget = { id: string; path?: string; hostId?: ExecutionHostId }

// The handle or pane names no live terminal here, so removal cannot stop it.
const NO_TERMINAL_CODES = new Set([
  'terminal_handle_stale',
  'terminal_gone',
  'terminal_not_found',
  'terminal_unsupported_for_agent_session'
])

const NO_CHAT_CODES = new Set<string>([
  ORCHESTRATION_SESSION_CALLER_ERROR_CODES.unknown,
  ORCHESTRATION_SESSION_CALLER_ERROR_CODES.notLive
])

/**
 * Removal stops every terminal and agent session the workspace owns before deleting it, so a
 * command issued from one of them would be killed before it could report anything (#47665). Name
 * the caller so the host can reply before that stop instead (replyBeforeCallerStop).
 */
export async function findCallerInRemovalTarget(
  client: CallerTerminalLookupClient,
  target: RemovalTarget,
  env: NodeJS.ProcessEnv = process.env
): Promise<CallerInRemovalTarget | undefined> {
  // Another environment or another Orca profile never owns this terminal or session.
  if (
    client.isRemote ||
    (client.userDataPath && isLaunchedByAnotherRuntime(env, client.userDataPath))
  ) {
    return undefined
  }
  const terminal = await resolveCallerTerminal(client, env)
  if (terminal) {
    return isSameWorkspace(terminal, target)
      ? { kind: 'terminal', handle: terminal.handle }
      : undefined
  }
  const session = await resolveCallerChatSession(client, env)
  return session && isSameWorkspace(session, target)
    ? { kind: 'session', address: session.address }
    : undefined
}

/** For hosts without replyBeforeCallerStop: they would stop the caller before replying. */
export function callerStopUnsupportedError(
  caller: CallerInRemovalTarget,
  target: string
): RuntimeClientError {
  const what =
    caller.kind === 'terminal'
      ? `the terminal running it (${caller.handle})`
      : `the agent session running it (${caller.address})`
  return new RuntimeClientError(
    'caller_in_target_workspace_unsupported',
    `orca worktree rm would stop ${what} before it could report anything: it belongs to ${target}, and the Orca that owns that workspace is too old to answer first. Nothing was removed.`,
    {
      ...(caller.kind === 'terminal'
        ? { callerTerminal: caller.handle }
        : { callerSession: caller.address }),
      nextSteps: ['Update Orca, or run the same command from another workspace.']
    }
  )
}

function isSameWorkspace(
  caller: { worktreeId: string; executionHostId?: ExecutionHostId },
  target: RemovalTarget
): boolean {
  // Worktree ids are path-derived, so two hosts can share one; the host tells them apart.
  const hostsDiffer =
    caller.executionHostId !== undefined &&
    target.hostId !== undefined &&
    caller.executionHostId !== target.hostId
  return worktreeIdsEqual(caller.worktreeId, target.id) && !hostsDiffer
}

function hasErrorCode(error: unknown, codes: ReadonlySet<string>): boolean {
  return error instanceof RuntimeClientError && (codes.has(error.code) || codes.has(error.message))
}

// A code may arrive as the message, as in hasErrorCode.
function saysMethodMissing(error: unknown, before: HostsBefore): boolean {
  return (
    error instanceof RuntimeClientError &&
    (isMethodMissing(error, before) || isMethodMissing({ code: error.message }, before))
  )
}

async function resolveCallerTerminal(
  client: CallerTerminalLookupClient,
  env: NodeJS.ProcessEnv
): Promise<CallerTerminal | undefined> {
  const handle = env.ORCA_TERMINAL_HANDLE?.trim()
  if (handle) {
    const shown = await showCallerTerminal(client, handle)
    if (shown) {
      return shown
    }
  }
  const paneKey = readCallerPaneKey(env)?.trim()
  if (!paneKey) {
    return undefined
  }
  // Daemon PTYs survive restarts with a reminted handle; resolvePane still finds the live owner.
  return resolveCallerPane(client, paneKey)
}

async function showCallerTerminal(
  client: CallerTerminalLookupClient,
  handle: string
): Promise<CallerTerminal | undefined> {
  try {
    const { terminal } = (await client.call('terminal.show', { terminal: handle })).result
    return {
      handle,
      worktreeId: terminal.worktreeId,
      executionHostId: terminal.executionHostId
    }
  } catch (error) {
    if (hasErrorCode(error, NO_TERMINAL_CODES)) {
      return undefined
    }
    throw error
  }
}

async function resolveCallerPane(
  client: CallerTerminalLookupClient,
  paneKey: string
): Promise<CallerTerminal | undefined> {
  try {
    const { terminal } = (await client.call('terminal.resolvePane', { paneKey })).result
    if (!terminal.worktreeId || terminal.connected === false) {
      return undefined
    }
    return {
      handle: terminal.handle,
      worktreeId: terminal.worktreeId,
      executionHostId: terminal.executionHostId
    }
  } catch (error) {
    if (hasErrorCode(error, NO_TERMINAL_CODES) || saysMethodMissing(error, HOSTS_BEFORE.v1_4_82)) {
      return undefined
    }
    throw error
  }
}

async function resolveCallerChatSession(
  client: CallerTerminalLookupClient,
  env: NodeJS.ProcessEnv
): Promise<{ address: string; worktreeId: string; executionHostId: ExecutionHostId } | undefined> {
  const sessionId = createChatCallerEvidence(env)?.agentSessionId
  if (!sessionId) {
    return undefined
  }
  const address = `${ORCA_SESSION_ADDRESS_PREFIX}${sessionId}`
  try {
    const { location } = (await client.call('orchestration.partyLocation', { address })).result
    if (location?.kind !== 'chat') {
      return undefined
    }
    return {
      address,
      worktreeId: location.worktreeId,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
  } catch (error) {
    if (hasErrorCode(error, NO_CHAT_CODES) || saysMethodMissing(error, HOSTS_BEFORE.v1_4_223)) {
      return undefined
    }
    throw error
  }
}
