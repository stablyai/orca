import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isRuntimePathAbsolute } from '#shared/file-access/cross-platform-path'
import { agentSessionOwnerObservationIsLive } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  terminalResumeBlocked,
  type StructuredProviderSessionOwnership
} from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { ensureStructuredAgentSessionHostUnlessRefused } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'
import { resumeCommandOwners, resumesOwnedSession } from './history-row-ownership-lookup'
import {
  cwdScopeKeys,
  lexicalCwdScopeKeys,
  LOCAL_PATH_FLAVOR,
  resolveTerminalCwdCandidates
} from './resume-command-cwd-keys'
import { createOwnedChatDirectoryWaveResolver } from './resume-command-workspace-dirs'
import { readResumeInvocations } from './resume-invocations'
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
const WAVE_SIZES = [1, 4, CWD_SCOPE_CONCURRENCY] as const

type OwnershipScopeCheck =
  | { kind: 'unconditional'; ownership: StructuredProviderSessionOwnership }
  | { kind: 'cwd'; ownership: StructuredProviderSessionOwnership; provider: StructuredAgentId }

function ownedLaunchDirectory(ownership: StructuredProviderSessionOwnership): string | undefined {
  return ownership.launchDirectory?.trim() ? ownership.launchDirectory : undefined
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

  const hostDeps = getStructuredAgentSessionHost()?.deps
  const resolveOwnedDirBatch = createOwnedChatDirectoryWaveResolver(hostDeps, CWD_SCOPE_CONCURRENCY)
  const dirByWorkspaceId = new Map<string, string | null>()

  const directoryMatches = async (
    provider: StructuredAgentId,
    chatCwd: string
  ): Promise<boolean> => {
    if (!isRuntimePathAbsolute(chatCwd, LOCAL_PATH_FLAVOR)) {
      return true
    }
    const termKeys = termKeysByProvider.get(provider)!
    if (setsOverlap(lexicalCwdScopeKeys(provider, chatCwd), termKeys)) {
      return true
    }
    return setsOverlap(await keysFor(provider, chatCwd), termKeys)
  }

  let cursor = 0
  let waveIndex = 0
  while (cursor < checks.length) {
    // Check leading unconditional or pinned entries before touching workspace catalog resolution.
    while (cursor < checks.length) {
      const check = checks[cursor]!
      if (check.kind === 'unconditional') {
        throw resumeOwnershipError(check.ownership)
      }
      const pinned = ownedLaunchDirectory(check.ownership)
      if (!pinned) {
        break
      }
      if (await directoryMatches(check.provider, pinned)) {
        throw resumeOwnershipError(check.ownership)
      }
      cursor += 1
    }
    if (cursor >= checks.length) {
      return
    }

    const waveSize = WAVE_SIZES[Math.min(waveIndex, WAVE_SIZES.length - 1)]!
    waveIndex += 1
    const wave: Extract<OwnershipScopeCheck, { kind: 'cwd' }>[] = []
    const waveUnpinnedIds = new Set<string>()
    while (cursor < checks.length && wave.length < waveSize) {
      const check = checks[cursor]!
      if (
        check.kind === 'unconditional' ||
        (wave.length > 0 && ownedLaunchDirectory(check.ownership))
      ) {
        break
      }
      wave.push(check)
      if (!ownedLaunchDirectory(check.ownership)) {
        const workspaceId = check.ownership.workspaceId
        if (!dirByWorkspaceId.has(workspaceId)) {
          waveUnpinnedIds.add(workspaceId)
        }
      }
      cursor += 1
    }

    if (waveUnpinnedIds.size > 0) {
      const resolvedWave = await resolveOwnedDirBatch([...waveUnpinnedIds])
      for (const [workspaceId, dir] of resolvedWave) {
        dirByWorkspaceId.set(workspaceId, dir)
      }
    }

    // Check lexical/fail-closed hits in order; never run realpath past a guaranteed earlier refusal.
    const toPrecompute = new Map<string, { provider: StructuredAgentId; cwd: string }>()
    for (const check of wave) {
      const chatCwd =
        ownedLaunchDirectory(check.ownership) ||
        dirByWorkspaceId.get(check.ownership.workspaceId) ||
        null
      const termKeys = termKeysByProvider.get(check.provider)!
      if (
        !chatCwd ||
        !isRuntimePathAbsolute(chatCwd, LOCAL_PATH_FLAVOR) ||
        setsOverlap(lexicalCwdScopeKeys(check.provider, chatCwd), termKeys)
      ) {
        if (toPrecompute.size === 0) {
          throw resumeOwnershipError(check.ownership)
        }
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

    for (const check of wave) {
      const chatCwd =
        ownedLaunchDirectory(check.ownership) ||
        dirByWorkspaceId.get(check.ownership.workspaceId) ||
        null
      if (!chatCwd || (await directoryMatches(check.provider, chatCwd))) {
        throw resumeOwnershipError(check.ownership)
      }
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
