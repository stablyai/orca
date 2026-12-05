import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES } from '../../shared/orchestration/orchestration-session-caller-codes'
import type { OrchestrationPartyLocationResult } from '../../shared/orchestration/orchestration-caller-status'
import type {
  RuntimeTerminalResolvePane,
  RuntimeTerminalShow
} from '../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  worktreeRemovalCallerConflict,
  type WorktreeRemovalCaller
} from '../../shared/worktree/removal/worktree-removal-caller'
import { createChatCallerEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import { isLaunchedByAnotherRuntime } from '../runtime/connection/runtime-source-fence'
import { RuntimeClientError } from '../runtime/connection/types'

type CallerTerminal = {
  handle: string
  worktreeId: string
  executionHostId?: ExecutionHostId
}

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

const NO_PANE_CODES = new Set([...NO_TERMINAL_CODES, 'method_not_found'])

const NO_CHAT_CODES = new Set<string>([
  'method_not_found',
  ORCHESTRATION_SESSION_CALLER_ERROR_CODES.unknown,
  ORCHESTRATION_SESSION_CALLER_ERROR_CODES.notLive
])

/**
 * Removal stops every terminal and agent session the workspace owns before deleting it, so a
 * command issued from one of them is killed before it can report anything (#47665). Refuse instead
 * of stopping the caller.
 */
export async function refuseRemovalFromOwnTerminal(
  client: CallerTerminalLookupClient,
  target: RemovalTarget,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const caller = await resolveWorktreeRemovalCaller(client, env)
  if (caller) {
    assertWorktreeRemovalCallerOutside(caller, target)
  }
}

export function assertWorktreeRemovalCallerOutside(
  caller: WorktreeRemovalCaller,
  target: RemovalTarget
): void {
  const conflict = worktreeRemovalCallerConflict(caller, target)
  if (conflict) {
    throw new RuntimeClientError(conflict.code, conflict.message, conflict.data)
  }
}

export async function resolveWorktreeRemovalCaller(
  client: CallerTerminalLookupClient,
  env: NodeJS.ProcessEnv = process.env
): Promise<WorktreeRemovalCaller | undefined> {
  // Another environment or another Orca profile never owns this terminal or session.
  if (
    client.isRemote ||
    (client.userDataPath && isLaunchedByAnotherRuntime(env, client.userDataPath))
  ) {
    return undefined
  }
  const terminal = await resolveCallerTerminal(client, env)
  if (terminal) {
    return {
      kind: 'terminal',
      address: terminal.handle,
      worktreeId: terminal.worktreeId,
      executionHostId: terminal.executionHostId
    }
  }
  const session = await resolveCallerChatSession(client, env)
  return session ? { ...session, kind: 'session' } : undefined
}

function hasErrorCode(error: unknown, codes: ReadonlySet<string>): boolean {
  return error instanceof RuntimeClientError && (codes.has(error.code) || codes.has(error.message))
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
  const paneKey = env.ORCA_PANE_KEY?.trim()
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
    if (hasErrorCode(error, NO_PANE_CODES)) {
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
    if (hasErrorCode(error, NO_CHAT_CODES)) {
      return undefined
    }
    throw error
  }
}
