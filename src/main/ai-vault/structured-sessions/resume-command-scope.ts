import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { agentSessionOwnerObservationIsLive } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  terminalResumeBlocked,
  type StructuredProviderSessionOwnership
} from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { ensureStructuredAgentSessionHostUnlessRefused } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'
import { resumeCommandOwners, resumesOwnedSession } from './history-row-ownership-lookup'
import { resolveTerminalCwdCandidates } from './resume-command-cwd-keys'
import { TerminalDirectories, type ChatDirectory } from './resume-command-terminal-directories'
import { createOwnedChatDirectoryWaveResolver } from './resume-command-workspace-dirs'
import { readResumeInvocations, type ResumeInvocation } from './resume-invocations'
import { launcherChangesCwd } from './resume-launcher-cwd'

export type ResumeCommandScope = {
  /** Working directory where the command starts on the local host. Absent/null fails closed. */
  cwd?: string | null
  /** Spawn-time fallback directory if `cwd` does not exist on disk (`null` = unknown fallback, fail closed). */
  missingCwdFallback?: string | null
  /** WSL distro where the command runs (`null` for native local host). Absent skips distro filtering. */
  wslDistro?: string | null
  /** True when the caller proved the command runs on a non-local host (e.g. SSH). */
  remote?: boolean
}

export type ResumeCommandScopeInput =
  | ResumeCommandScope
  | (() => Promise<ResumeCommandScope | undefined> | ResumeCommandScope | undefined)

const CWD_SCOPE_CONCURRENCY = 16
// Start with 1 so an immediate unpinned conflict never resolves unrelated workspaces, then expand.
const WAVE_SIZES: readonly number[] = [1, 4]

/** An owned chat the command may resume. It is refused unless it clearly runs in another directory. */
type OwnedChatCheck = { ownership: StructuredProviderSessionOwnership } & (
  | { kind: 'any-directory' }
  | { kind: 'launch-directory'; provider: StructuredAgentId; cwd: string }
  | WorkspaceCheck
)
type WorkspaceCheck = {
  kind: 'workspace-directory'
  provider: StructuredAgentId
  ownership: StructuredProviderSessionOwnership
}

export async function assertLegacyAiVaultResumeCommandAllowed(
  command: string | readonly string[],
  ensureHost: () => Promise<void>,
  scope?: ResumeCommandScopeInput
): Promise<void> {
  if (typeof scope === 'object' && scope?.remote) {
    return
  }
  const invocations = await readResumeInvocations(command)
  if (invocations.length === 0) {
    return
  }
  await ensureStructuredAgentSessionHostUnlessRefused(ensureHost)
  const blocked = resumeCommandOwners(invocations).filter(
    (ownership) =>
      terminalResumeBlocked(ownership) &&
      invocations.some((invocation) => resumesOwnedSession(invocation, ownership))
  )
  if (blocked.length === 0) {
    return
  }
  const resolvedScope = typeof scope === 'function' ? await scope() : scope
  if (resolvedScope?.remote) {
    return
  }
  const checks = ownedChatChecks(blocked, invocations, resolvedScope?.wslDistro)
  if (checks.length === 0) {
    return
  }
  const terminalCwds = await resolveTerminalCwdCandidates(resolvedScope)
  if (!terminalCwds) {
    throw resumeOwnershipError(checks[0]!.ownership)
  }
  const terminal = new TerminalDirectories()
  await terminal.read(
    new Set(checks.flatMap((check) => (check.kind === 'any-directory' ? [] : [check.provider]))),
    terminalCwds
  )
  await refuseChatsInDirectories(checks, terminal)
}

/** What to check, in order. Ends at the first chat refused whatever the directory, and throws if
 *  nothing comes before it. */
function ownedChatChecks(
  blocked: readonly StructuredProviderSessionOwnership[],
  invocations: readonly ResumeInvocation[],
  terminalDistro: string | null | undefined
): OwnedChatCheck[] {
  const checks: OwnedChatCheck[] = []
  for (const ownership of blocked) {
    if (ownershipOutsideResumeHost(ownership, terminalDistro)) {
      continue
    }
    for (const invocation of invocations) {
      if (!resumesOwnedSession(invocation, ownership)) {
        continue
      }
      const cwdPreserved =
        invocation.commandIndex === 0 && !launcherChangesCwd(invocation.launcherWords)
      if (invocation.target !== null || invocation.scope !== 'cwd' || !cwdPreserved) {
        if (checks.length === 0) {
          throw resumeOwnershipError(ownership)
        }
        checks.push({ kind: 'any-directory', ownership })
        return checks
      }
      const { provider } = invocation
      const cwd = ownership.launchDirectory
      checks.push(
        cwd?.trim()
          ? { kind: 'launch-directory', ownership, provider, cwd }
          : { kind: 'workspace-directory', ownership, provider }
      )
    }
  }
  return checks
}

async function refuseChatsInDirectories(
  checks: readonly OwnedChatCheck[],
  terminal: TerminalDirectories
): Promise<void> {
  const resolveWorkspaceDirectories = createOwnedChatDirectoryWaveResolver(
    getStructuredAgentSessionHost()?.deps,
    CWD_SCOPE_CONCURRENCY
  )
  const directoryByWorkspace = new Map<string, string | null>()
  let waveIndex = 0
  let cursor = 0
  while (cursor < checks.length) {
    const check = checks[cursor]!
    if (check.kind !== 'workspace-directory') {
      if (check.kind === 'any-directory' || (await terminal.matches(check))) {
        throw resumeOwnershipError(check.ownership)
      }
      cursor += 1
      continue
    }
    const wave = workspaceWave(checks, cursor, WAVE_SIZES[waveIndex] ?? CWD_SCOPE_CONCURRENCY)
    waveIndex += 1
    cursor += wave.length
    const unresolved = new Set(
      wave
        .map(({ ownership }) => ownership.workspaceId)
        .filter((workspaceId) => !directoryByWorkspace.has(workspaceId))
    )
    if (unresolved.size > 0) {
      for (const [workspaceId, directory] of await resolveWorkspaceDirectories([...unresolved])) {
        directoryByWorkspace.set(workspaceId, directory)
      }
    }
    await refuseWorkspaceWave(wave, directoryByWorkspace, terminal)
  }
}

/** The checks from `start` on whose directory comes from their workspace, at most `size`. */
function workspaceWave(
  checks: readonly OwnedChatCheck[],
  start: number,
  size: number
): WorkspaceCheck[] {
  const wave: WorkspaceCheck[] = []
  for (const check of checks.slice(start, start + size)) {
    if (check.kind !== 'workspace-directory') {
      break
    }
    wave.push(check)
  }
  return wave
}

async function refuseWorkspaceWave(
  wave: readonly WorkspaceCheck[],
  directoryByWorkspace: ReadonlyMap<string, string | null>,
  terminal: TerminalDirectories
): Promise<void> {
  const chats = wave.map(({ provider, ownership }) => ({
    ownership,
    provider,
    cwd: directoryByWorkspace.get(ownership.workspaceId) || null
  }))
  // Check lexical/fail-closed hits in order; never run realpath past a guaranteed earlier refusal.
  const unread: ChatDirectory[] = []
  for (const { ownership, provider, cwd } of chats) {
    if (!cwd || terminal.matchesByPath({ provider, cwd })) {
      if (unread.length === 0) {
        throw resumeOwnershipError(ownership)
      }
      break
    }
    if (!terminal.isRead({ provider, cwd })) {
      unread.push({ provider, cwd })
    }
  }
  if (unread.length > 0) {
    await terminal.readAhead(unread, CWD_SCOPE_CONCURRENCY)
  }
  for (const { ownership, provider, cwd } of chats) {
    if (!cwd || (await terminal.matches({ provider, cwd }))) {
      throw resumeOwnershipError(ownership)
    }
  }
}

function resumeOwnershipError(
  ownership: Pick<StructuredProviderSessionOwnership, 'ownerObservation'>
): Error {
  return new Error(
    agentSessionOwnerObservationIsLive(ownership.ownerObservation)
      ? 'agent_session_conflict'
      : 'agent_session_ownership_unknown'
  )
}

function ownershipOutsideResumeHost(
  ownership: Pick<StructuredProviderSessionOwnership, 'executionHostId' | 'wslDistro'>,
  termDistro: string | null | undefined
): boolean {
  if (termDistro === undefined) {
    return false
  }
  if (ownership.executionHostId && ownership.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return true
  }
  return (ownership.wslDistro?.toLowerCase() ?? null) !== (termDistro?.toLowerCase() ?? null)
}
