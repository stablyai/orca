import { forEachWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { isRuntimePathAbsolute } from '../../../shared/file-access/cross-platform-path'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'
import { agentSessionOwnerObservationIsLive } from '../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { StructuredAgentId } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentSessionHostDeps } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  terminalResumeBlocked,
  type StructuredProviderSessionOwnership
} from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { ensureStructuredAgentSessionHostUnlessRefused } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'
import {
  parseResumeInvocations,
  resumeCommandOwners,
  resumesOwnedSession
} from './history-row-ownership-lookup'
import {
  cwdScopeKeys,
  LOCAL_PATH_FLAVOR,
  resolveTerminalCwdCandidates
} from './resume-command-cwd-keys'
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

type WorkspacePathResolvers = Pick<
  StructuredAgentSessionHostDeps,
  'resolveWorkspacePath' | 'resolveWorkspacePaths'
>

type OwnershipScopeCheck =
  | { kind: 'unconditional'; ownership: StructuredProviderSessionOwnership }
  | { kind: 'cwd'; ownership: StructuredProviderSessionOwnership; provider: StructuredAgentId }

export async function assertLegacyAiVaultResumeCommandAllowed(
  command: string | readonly string[],
  ensureHost: () => Promise<void>,
  scope?: ResumeCommandScopeInput
): Promise<void> {
  if (typeof scope === 'object' && scope?.remote) {
    return
  }
  const invocations = parseResumeInvocations(command)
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
  const checks: OwnershipScopeCheck[] = []
  collectChecks: for (const ownership of blocked) {
    if (ownershipOutsideResumeHost(ownership, resolvedScope?.wslDistro)) {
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
        checks.push({ kind: 'unconditional', ownership })
        break collectChecks
      }
      checks.push({ kind: 'cwd', ownership, provider: invocation.provider })
    }
  }
  if (checks.length === 0) {
    return
  }

  const keyCache = new Map<string, Promise<Set<string>>>()
  const keysFor = (provider: StructuredAgentId, cwd: string): Promise<Set<string>> => {
    const cacheKey = `${provider}\0${cwd}`
    let cached = keyCache.get(cacheKey)
    if (!cached) {
      cached = cwdScopeKeys(provider, cwd)
      keyCache.set(cacheKey, cached)
    }
    return cached
  }

  const terminalCandidates = await resolveTerminalCwdCandidates(resolvedScope)
  if (!terminalCandidates) {
    throw resumeOwnershipError(checks[0]!.ownership)
  }

  const providers = new Set<StructuredAgentId>()
  for (const check of checks) {
    if (check.kind === 'cwd') {
      providers.add(check.provider)
    }
  }
  const termKeysByProvider = new Map<StructuredAgentId, Set<string>>()
  await Promise.all(
    [...providers].map(async (provider) => {
      const sets = await Promise.all([...terminalCandidates].map((cwd) => keysFor(provider, cwd)))
      const merged = new Set<string>()
      for (const set of sets) {
        for (const key of set) {
          merged.add(key)
        }
      }
      termKeysByProvider.set(provider, merged)
    })
  )

  // Check any leading pinned entries before touching workspace catalog resolution.
  let nextIndex = 0
  while (nextIndex < checks.length) {
    const check = checks[nextIndex]!
    if (check.kind === 'unconditional') {
      throw resumeOwnershipError(check.ownership)
    }
    const pinned = check.ownership.launchDirectory?.trim()
    if (!pinned) {
      break
    }
    if (
      !isRuntimePathAbsolute(pinned, LOCAL_PATH_FLAVOR) ||
      setsOverlap(await keysFor(check.provider, pinned), termKeysByProvider.get(check.provider)!)
    ) {
      throw resumeOwnershipError(check.ownership)
    }
    nextIndex += 1
  }
  if (nextIndex >= checks.length) {
    return
  }

  const remaining = checks.slice(nextIndex)
  const unpinnedIds = new Set<string>()
  for (const check of remaining) {
    if (check.kind === 'cwd' && !check.ownership.launchDirectory?.trim()) {
      unpinnedIds.add(check.ownership.workspaceId)
    }
  }
  const hostDeps = getStructuredAgentSessionHost()?.deps
  const dirByWorkspaceId = await resolveOwnedChatDirectories([...unpinnedIds], hostDeps)

  // Precompute scope keys concurrently for distinct directories reachable before any unconditional fail.
  const toPrecompute = new Map<string, { provider: StructuredAgentId; cwd: string }>()
  for (const check of remaining) {
    if (check.kind === 'unconditional') {
      break
    }
    const chatCwd =
      check.ownership.launchDirectory?.trim() ||
      dirByWorkspaceId.get(check.ownership.workspaceId) ||
      null
    if (!chatCwd || !isRuntimePathAbsolute(chatCwd, LOCAL_PATH_FLAVOR)) {
      break
    }
    const cacheKey = `${check.provider}\0${chatCwd}`
    if (!keyCache.has(cacheKey) && !toPrecompute.has(cacheKey)) {
      toPrecompute.set(cacheKey, { provider: check.provider, cwd: chatCwd })
    }
  }
  if (toPrecompute.size > 0) {
    await forEachWithConcurrency(
      [...toPrecompute.values()],
      CWD_SCOPE_CONCURRENCY,
      async (item) => {
        await keysFor(item.provider, item.cwd)
      }
    )
  }

  for (const check of remaining) {
    if (check.kind === 'unconditional') {
      throw resumeOwnershipError(check.ownership)
    }
    const chatCwd =
      check.ownership.launchDirectory?.trim() ||
      dirByWorkspaceId.get(check.ownership.workspaceId) ||
      null
    if (
      !chatCwd ||
      !isRuntimePathAbsolute(chatCwd, LOCAL_PATH_FLAVOR) ||
      setsOverlap(await keysFor(check.provider, chatCwd), termKeysByProvider.get(check.provider)!)
    ) {
      throw resumeOwnershipError(check.ownership)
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

function setsOverlap(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  for (const item of left) {
    if (right.has(item)) {
      return true
    }
  }
  return false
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

async function resolveWorkspacePathBatch(
  workspaceIds: readonly string[],
  resolvers: WorkspacePathResolvers | undefined
): Promise<ReadonlyMap<string, string | null> | null> {
  if (workspaceIds.length === 0 || !resolvers) {
    return new Map()
  }
  if (resolvers.resolveWorkspacePaths) {
    // Global batch rejection fails closed rather than silently dropping taskFolderRoot/folder paths.
    return resolvers.resolveWorkspacePaths(workspaceIds).catch(() => null)
  }
  const resolveOne = resolvers.resolveWorkspacePath
  if (!resolveOne) {
    return new Map()
  }
  const resolved = new Map<string, string | null>()
  await forEachWithConcurrency(workspaceIds, CWD_SCOPE_CONCURRENCY, async (workspaceId) => {
    resolved.set(workspaceId, await resolveOne(workspaceId).catch(() => null))
  })
  return resolved
}

async function resolveOwnedChatDirectories(
  workspaceIds: readonly string[],
  resolvers: WorkspacePathResolvers | undefined
): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>()
  if (workspaceIds.length === 0) {
    return result
  }
  const firstPass = await resolveWorkspacePathBatch(workspaceIds, resolvers)
  if (firstPass === null) {
    for (const workspaceId of workspaceIds) {
      result.set(workspaceId, null)
    }
    return result
  }
  const physicalFallbacks = new Set<string>()
  for (const workspaceId of workspaceIds) {
    if (firstPass.get(workspaceId)) {
      continue
    }
    const physical = physicalWorkspaceOf(workspaceId)
    if (physical !== workspaceId && !firstPass.has(physical)) {
      physicalFallbacks.add(physical)
    }
  }
  const secondPass =
    physicalFallbacks.size > 0
      ? await resolveWorkspacePathBatch([...physicalFallbacks], resolvers)
      : new Map<string, string | null>()
  if (secondPass === null) {
    for (const workspaceId of workspaceIds) {
      result.set(workspaceId, null)
    }
    return result
  }
  for (const workspaceId of workspaceIds) {
    const physical = physicalWorkspaceOf(workspaceId)
    const raw =
      firstPass.get(workspaceId) ||
      (physical !== workspaceId
        ? firstPass.get(physical) || secondPass.get(physical) || null
        : null) ||
      splitWorktreeIdForFilesystem(workspaceId)?.worktreePath ||
      null
    result.set(workspaceId, raw?.trim() || null)
  }
  return result
}
