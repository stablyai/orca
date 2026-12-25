import {
  canonicalExecutionHostId,
  getConnectionExecutionHostId,
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { readCallerPaneKey } from '../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES } from '../../shared/orchestration/orchestration-session-caller-codes'
import type { OrchestrationPartyLocationResult } from '../../shared/orchestration/orchestration-caller-status'
import type { Repo } from '../../shared/repository/repo-types'
import type {
  RuntimeTerminalResolvePane,
  RuntimeTerminalShow
} from '../../shared/terminal/runtime/runtime-terminal-contracts'
import { splitWorktreeId, worktreeIdsEqual } from '../../shared/worktree/id'
import { createChatCallerEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import { isLaunchedByAnotherRuntime } from '../runtime/connection/runtime-source-fence'
import { RuntimeClientError } from '../runtime/connection/types'

type CallerTerminal = {
  handle: string
  worktreeId: string
  executionHostId?: ExecutionHostId
}

/** The local caller's own terminal or agent session, together with its resolved workspace and host. */
export type LocalRuntimeCaller =
  | { kind: 'terminal'; handle: string; worktreeId: string; executionHostId?: ExecutionHostId }
  | { kind: 'session'; address: string; worktreeId: string; executionHostId: ExecutionHostId }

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

type RepoShowPayload = {
  repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'> & { path?: string }
}

/** The slice of RuntimeClient needed to verify whether the caller lives inside the target repo. */
export type RepoCallerLookupClient = CallerTerminalLookupClient & {
  call(method: 'repo.show', params: { repo: string }): Promise<{ result: RepoShowPayload }>
}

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

/** Resolves the caller's live local terminal or structured chat session, if invoked from inside one. */
export async function resolveLocalRuntimeCaller(
  client: CallerTerminalLookupClient,
  env: NodeJS.ProcessEnv = process.env
): Promise<LocalRuntimeCaller | undefined> {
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
      handle: terminal.handle,
      worktreeId: terminal.worktreeId,
      executionHostId: terminal.executionHostId
    }
  }
  const session = await resolveCallerChatSession(client, env)
  return session
    ? {
        kind: 'session',
        address: session.address,
        worktreeId: session.worktreeId,
        executionHostId: session.executionHostId
      }
    : undefined
}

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
  const caller = await resolveLocalRuntimeCaller(client, env)
  if (!caller || !isSameWorkspace(caller, target)) {
    return undefined
  }
  return caller.kind === 'terminal'
    ? { kind: 'terminal', handle: caller.handle }
    : { kind: 'session', address: caller.address }
}

/** The exact repo row verified by the self-removal guard, ready to forward to `repo.rm`. */
export type ResolvedRepoRemovalTarget = {
  repo: string
  repoHostId: ExecutionHostId
}

/**
 * Project removal stops every terminal and agent session owned by the repo before answering, so
 * refuse upfront if the caller runs inside a worktree belonging to that repo. Returns the exact
 * resolved target whenever `repo.show` ran so `repo.rm` cannot resolve a different row later.
 */
export async function refuseRepoRemovalFromOwnSession(
  client: RepoCallerLookupClient,
  repoSelector: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<ResolvedRepoRemovalTarget | undefined> {
  const caller = await resolveLocalRuntimeCaller(client, env)
  if (!caller) {
    return undefined
  }
  const callerRepoId = splitWorktreeId(caller.worktreeId)?.repoId
  if (!callerRepoId) {
    return undefined
  }
  const { repo: targetRepo } = (await client.call('repo.show', { repo: repoSelector })).result
  const targetHostId = getRepoExecutionHostId(targetRepo)
  const resolvedTarget: ResolvedRepoRemovalTarget = {
    repo: `id:${targetRepo.id}`,
    repoHostId: targetHostId
  }
  if (callerRepoId !== targetRepo.id) {
    return resolvedTarget
  }
  // Teardown fences by getRepoSshConnectionId (mapping a `runtime:` stamp with null connectionId to local).
  const teardownHostId = getConnectionExecutionHostId(getRepoSshConnectionId(targetRepo))
  if (
    caller.executionHostId !== undefined &&
    !executionHostIdsMatch(caller.executionHostId, targetHostId) &&
    !executionHostIdsMatch(caller.executionHostId, teardownHostId)
  ) {
    return resolvedTarget
  }
  const targetLabel = targetRepo.path ?? targetRepo.id
  if (caller.kind === 'terminal') {
    throw new RuntimeClientError(
      'caller_terminal_in_target_repo',
      `orca repo rm would stop the terminal running it (${caller.handle}): that terminal belongs to the repo being removed, ${targetLabel}. Nothing was removed.`,
      {
        callerTerminal: caller.handle,
        repoId: targetRepo.id,
        nextSteps: ['Run the same command from a terminal or session outside this repo.']
      }
    )
  }
  throw new RuntimeClientError(
    'caller_session_in_target_repo',
    `orca repo rm would stop the agent session running it (${caller.address}): that session belongs to the repo being removed, ${targetLabel}. Nothing was removed.`,
    {
      callerSession: caller.address,
      repoId: targetRepo.id,
      nextSteps: ['Run the same command from a terminal or session outside this repo.']
    }
  )
}

function executionHostIdsMatch(a: ExecutionHostId, b: ExecutionHostId): boolean {
  return (canonicalExecutionHostId(a) ?? a) === (canonicalExecutionHostId(b) ?? b)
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
