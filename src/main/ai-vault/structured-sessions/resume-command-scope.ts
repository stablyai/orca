import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  foldDarwinPrivateTmp,
  isRuntimePathAbsolute,
  msysDrivePathToWindows,
  normalizeRuntimePathForLocalPlatform,
  resolveRuntimePath
} from '../../../shared/file-access/cross-platform-path'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'
import { agentSessionOwnerObservationIsLive } from '../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { StructuredAgentId } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  terminalResumeBlocked,
  type StructuredProviderSessionOwnership
} from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { ensureStructuredAgentSessionHostUnlessRefused } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'
import { claudeProjectBuckets } from '../scanners/claude/claude-project-dir-encoding'
import {
  parseResumeInvocations,
  resumeCommandOwners,
  resumesOwnedSession
} from './history-row-ownership-lookup'
import { launcherChangesCwd } from './resume-launcher-cwd'

export type ResumeCommandScope = {
  /** Working directory where the command starts on the local host. Absent/null fails closed. */
  cwd?: string | null
  /** Extra candidate directories (e.g. PTY live cwd alongside caller cwd) that must not collide. */
  additionalCwds?: readonly (string | null | undefined)[]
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

const CASE_INSENSITIVE_HOST = process.platform === 'win32' || process.platform === 'darwin'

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
  const matchesCwd = createCwdScopeMatcher(
    getStructuredAgentSessionHost()?.deps.resolveWorkspacePath
  )
  for (const ownership of blocked) {
    if (ownershipOutsideResumeHost(ownership, resolvedScope?.wslDistro)) {
      continue
    }
    for (const invocation of invocations) {
      if (!resumesOwnedSession(invocation, ownership)) {
        continue
      }
      const cwdPreserved =
        invocation.commandIndex === 0 && !launcherChangesCwd(invocation.launcherWords)
      if (
        invocation.target !== null ||
        invocation.scope !== 'cwd' ||
        !cwdPreserved ||
        (await matchesCwd(invocation.provider, resolvedScope, ownership))
      ) {
        throw new Error(
          agentSessionOwnerObservationIsLive(ownership.ownerObservation)
            ? 'agent_session_conflict'
            : 'agent_session_ownership_unknown'
        )
      }
    }
  }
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

function createCwdScopeMatcher(
  resolveWorkspacePath: ((workspaceId: string) => Promise<string>) | undefined
) {
  const dirCache = new Map<string, string | null>()
  const keyCache = new Map<string, Promise<Set<string>>>()
  const existsCache = new Map<string, Promise<boolean>>()

  const keysFor = (provider: StructuredAgentId, cwd: string): Promise<Set<string>> => {
    const cacheKey = `${provider}\0${cwd}`
    let cached = keyCache.get(cacheKey)
    if (!cached) {
      cached = cwdScopeKeys(provider, cwd)
      keyCache.set(cacheKey, cached)
    }
    return cached
  }

  const isExistingDir = (rawPath: string): Promise<boolean> => {
    let cached = existsCache.get(rawPath)
    if (!cached) {
      const target = canonicalizePathInput(rawPath)
      cached = isWslUncPath(target)
        ? Promise.resolve(true)
        : stat(target).then(
            (info) => info.isDirectory(),
            () => false
          )
      existsCache.set(rawPath, cached)
    }
    return cached
  }

  return async (
    provider: StructuredAgentId,
    scope: ResumeCommandScope | undefined,
    ownership: Pick<StructuredProviderSessionOwnership, 'workspaceId' | 'launchDirectory'>
  ): Promise<boolean> => {
    const primaryCwd = scope?.cwd?.trim() ?? ''
    if (!primaryCwd || !isRuntimePathAbsolute(primaryCwd)) {
      return true
    }
    const candidates = new Set<string>([primaryCwd])
    for (const extra of scope?.additionalCwds ?? []) {
      const trimmed = extra?.trim()
      if (trimmed) {
        if (!isRuntimePathAbsolute(trimmed)) {
          return true
        }
        candidates.add(trimmed)
      }
    }
    if (scope && 'missingCwdFallback' in scope && !(await isExistingDir(primaryCwd))) {
      const fallback = scope.missingCwdFallback?.trim()
      if (!fallback || !isRuntimePathAbsolute(fallback)) {
        return true
      }
      candidates.add(fallback)
      if (!(await isExistingDir(fallback))) {
        const home = homedir().trim()
        if (home && isRuntimePathAbsolute(home)) {
          candidates.add(home)
        }
      }
    }
    const chatCwd = await resolveOwnedChatDirectory(ownership, resolveWorkspacePath, dirCache)
    if (!chatCwd || !isRuntimePathAbsolute(chatCwd)) {
      return true
    }
    const [chatKeys, ...termKeySets] = await Promise.all([
      keysFor(provider, chatCwd),
      ...[...candidates].map((cwd) => keysFor(provider, cwd))
    ])
    return termKeySets.some((termKeys) => {
      for (const item of termKeys) {
        if (chatKeys.has(item)) {
          return true
        }
      }
      return false
    })
  }
}

async function resolveOwnedChatDirectory(
  ownership: Pick<StructuredProviderSessionOwnership, 'workspaceId' | 'launchDirectory'>,
  resolveWorkspacePath: ((workspaceId: string) => Promise<string>) | undefined,
  cache: Map<string, string | null>
): Promise<string | null> {
  const pinned = ownership.launchDirectory?.trim()
  if (pinned) {
    return pinned
  }
  if (cache.has(ownership.workspaceId)) {
    return cache.get(ownership.workspaceId) ?? null
  }
  let resolved: string | null = null
  if (resolveWorkspacePath) {
    resolved = await resolveWorkspacePath(ownership.workspaceId).catch(() => null)
    if (!resolved) {
      const physical = physicalWorkspaceOf(ownership.workspaceId)
      if (physical !== ownership.workspaceId) {
        resolved = await resolveWorkspacePath(physical).catch(() => null)
      }
    }
  }
  if (!resolved) {
    resolved = splitWorktreeIdForFilesystem(ownership.workspaceId)?.worktreePath ?? null
  }
  const trimmed = resolved?.trim() || null
  cache.set(ownership.workspaceId, trimmed)
  return trimmed
}

function canonicalizePathInput(rawPath: string): string {
  let value = rawPath.trim()
  if (/^(?:\\\\\?\\|\/\/\?\/)UNC[\\/]/i.test(value)) {
    const prefix = value.startsWith('\\\\') ? '\\\\' : '//'
    value = `${prefix}${value.slice(8)}`
  } else if (/^(?:\\\\\?\\|\/\/\?\/)[A-Za-z]:[\\/]/.test(value)) {
    value = value.slice(4)
  }
  if (process.platform === 'win32') {
    value = msysDrivePathToWindows(value)
  }
  return isRuntimePathAbsolute(value) ? resolveRuntimePath(value, value) : value
}

async function cwdScopeKeys(provider: StructuredAgentId, rawPath: string): Promise<Set<string>> {
  const canonical = canonicalizePathInput(rawPath)
  const variants = new Set<string>()
  const keys = new Set<string>()
  const addVariant = (candidate: string) => {
    const trimmed = candidate.trim()
    if (!trimmed) {
      return
    }
    const normalized = foldDarwinPrivateTmp(
      normalizeRuntimePathForLocalPlatform(trimmed, process.platform),
      process.platform
    )
    variants.add(trimmed)
    variants.add(normalized)
    keys.add(`path:${CASE_INSENSITIVE_HOST ? normalized.toLowerCase() : normalized}`)
  }
  addVariant(canonical)
  if (!isWslUncPath(canonical)) {
    const resolved = await realpath(canonical).catch(() => null)
    if (resolved) {
      addVariant(canonicalizePathInput(resolved))
    }
  }
  if (provider === 'claude') {
    // Claude buckets fold non-alphanumerics to `-`, so distinct paths like my_app/my-app collide.
    for (const variant of variants) {
      for (const bucket of claudeProjectBuckets(variant)) {
        keys.add(`bucket:${CASE_INSENSITIVE_HOST ? bucket.toLowerCase() : bucket}`)
      }
    }
  }
  return keys
}
