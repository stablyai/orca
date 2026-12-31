import { lstat, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { resolveTerminalStartupCwd } from '#shared/shell/launch/terminal-startup-cwd'
import {
  hasTypedAgentPermission,
  type AgentPermissionChoice,
  type AgentPermissionSettings
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import {
  normalizeAgentPermissionFolderPath,
  resolveScopedAgentPermission,
  settingsWithResolvedScopedPermission,
  type AgentPermissionScopeOverride,
  type AgentPermissionScopeTarget,
  type ResolvedScopedAgentPermission
} from '#shared/agent-launch/permissions/agent-permission-scopes'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'

const WINDOWS_DRIVE_RE = /^([A-Za-z]):[\\/]/
const WINDOWS_UNC_RE = /^(\\\\[^\\/]+\\[^\\/]+)(?:[\\/](.*))?$/

function wslDistroKey(rawPath: string): string | null {
  return parseWslUncPath(rawPath)?.distro?.toLowerCase() ?? null
}

/**
 * Resolves a host filesystem path to its canonical real path asynchronously (`node:fs/promises`).
 *
 * Security invariants:
 * - Resolves existing paths directly with `realpath`, letting the OS resolve symlinks and `..`
 *   in exact kernel order.
 * - For paths whose trailing subdirectories do not yet exist (e.g. a worktree about to be created),
 *   resolves every existing prefix segment with `realpath` before applying `..` or appending
 *   missing leaf segments — never collapsing `..` across an unresolved symlink.
 * - Fails closed (`null`) on dangling symlinks, symlink loops (`ELOOP`), permission errors
 *   (`EACCES`), or non-absolute paths so an unresolved link can never grant broader access.
 */
async function resolveCanonicalPermissionPathAsync(rawPath: string): Promise<string | null> {
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\n') || trimmed.includes('\r')) {
    return null
  }
  // Confirm the raw input is an absolute path before touching the filesystem.
  if (normalizeAgentPermissionFolderPath(trimmed) === null) {
    return null
  }
  try {
    return await realpath(trimmed)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return null
    }
  }

  // Direct realpath failed with ENOENT/ENOTDIR. Check if the path itself is a dangling symlink.
  try {
    const entry = await lstat(trimmed)
    if (entry.isSymbolicLink()) {
      return null
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return null
    }
  }

  // Walk segment-by-segment from the root so symlinks are resolved before any `..` or tail segment.
  let root: string
  let rawSegments: string[]
  const uncMatch = WINDOWS_UNC_RE.exec(trimmed.replace(/\//g, '\\'))
  const driveMatch = WINDOWS_DRIVE_RE.exec(trimmed)
  if (uncMatch) {
    root = uncMatch[1]!
    rawSegments = (uncMatch[2] ?? '').split('\\')
  } else if (driveMatch) {
    root = `${driveMatch[1]!.toUpperCase()}:\\`
    rawSegments = trimmed.slice(2).replace(/\//g, '\\').split('\\')
  } else if (trimmed.startsWith('/')) {
    root = '/'
    rawSegments = trimmed.split('/')
  } else {
    return null
  }

  let current = await realpath(root).catch(() => root)
  const missingTail: string[] = []

  for (const segment of rawSegments) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      if (missingTail.length > 0) {
        missingTail.pop()
      } else {
        current = path.dirname(current)
      }
      continue
    }
    if (missingTail.length > 0) {
      missingTail.push(segment)
      continue
    }
    const candidate = path.join(current, segment)
    try {
      current = await realpath(candidate)
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return null
      }
      // Fail closed if the candidate is a dangling symlink.
      try {
        const stat = await lstat(candidate)
        if (stat.isSymbolicLink()) {
          return null
        }
      } catch (lstatError) {
        if (!isDefinitiveAbsence(lstatError)) {
          return null
        }
      }
      missingTail.push(segment)
    }
  }

  return missingTail.length > 0 ? path.join(current, ...missingTail) : current
}

type HostScopedPermissionOptions = {
  /** Explicit per-chat or per-launch choice (Level 1 precedence). */
  explicitChoice?: AgentPermissionChoice | null
  /** Skip local `realpath` calls when `target.cwd` refers to an SSH remote machine's filesystem. */
  isRemoteFs?: boolean
}

/**
 * Resolves the host directory a terminal launch will actually start in for folder-permission matching.
 * Anchors relative `requestedCwd` against `workspaceRoot` and matches the PTY spawn fallback to
 * `workspaceRoot` when a requested subfolder does not exist on disk.
 */
export async function resolveHostStartupPermissionCwdAsync(
  workspaceRoot: string,
  requestedCwd?: string | null,
  isRemoteFs = false
): Promise<string> {
  const resolved = resolveTerminalStartupCwd(workspaceRoot, requestedCwd) ?? workspaceRoot
  if (isRemoteFs || resolved === workspaceRoot) {
    return resolved
  }
  try {
    const info = await stat(resolved)
    if (info.isDirectory()) {
      return resolved
    }
  } catch {
    // Fall back to workspaceRoot when the requested subfolder is missing, matching PTY spawn (#7239).
  }
  try {
    const rootInfo = await stat(workspaceRoot)
    if (rootInfo.isDirectory()) {
      return workspaceRoot
    }
  } catch {
    // Preserve resolved path when workspaceRoot itself does not exist.
  }
  return resolved
}

/**
 * Resolves effective agent permissions on the execution host with async `realpath` canonicalization
 * of both the target working directory and configured `agentPermissionFolders` rules.
 */
export async function resolveScopedAgentPermissionOnHost(
  agent: string,
  settings: AgentPermissionSettings | null | undefined,
  target?: AgentPermissionScopeTarget | null,
  options?: HostScopedPermissionOptions
): Promise<ResolvedScopedAgentPermission> {
  if (options?.explicitChoice) {
    return resolveScopedAgentPermission(agent, settings, target, options.explicitChoice)
  }
  const folders = settings?.agentPermissionFolders
  const folderEntries = folders ? Object.entries(folders) : []
  if (
    !settings ||
    !target ||
    folderEntries.length === 0 ||
    options?.isRemoteFs === true ||
    !target.cwd
  ) {
    return resolveScopedAgentPermission(agent, settings, target, options?.explicitChoice)
  }

  const targetDistro = wslDistroKey(target.cwd)
  const [resolvedCwd, resolvedProjectRoot, resolvedRuleEntries] = await Promise.all([
    resolveCanonicalPermissionPathAsync(target.cwd),
    target.projectRootPath
      ? resolveCanonicalPermissionPathAsync(target.projectRootPath)
      : Promise.resolve(null),
    Promise.all(
      folderEntries.map(
        async ([rulePath, override]): Promise<[string, AgentPermissionScopeOverride] | null> => {
          // Never touch a stopped WSL distro when matching a path on Windows or another distro.
          const ruleDistro = wslDistroKey(rulePath)
          if (ruleDistro !== null && ruleDistro !== targetDistro) {
            return null
          }
          const canonicalRule = await resolveCanonicalPermissionPathAsync(rulePath)
          // Fail closed: skip dangling or inaccessible rule paths instead of matching syntactically.
          return canonicalRule ? [canonicalRule, override] : null
        }
      )
    )
  ])

  const canonicalFolders: Record<string, AgentPermissionScopeOverride> = {}
  for (const entry of resolvedRuleEntries) {
    if (!entry) {
      continue
    }
    const [canonicalRule, override] = entry
    canonicalFolders[canonicalRule] = override
  }

  // If the target path could not be safely canonicalized (e.g. dangling symlink / ELOOP / EACCES),
  // pass cwd: null so folder rules fail closed while project/global rules still resolve safely.
  return resolveScopedAgentPermission(
    agent,
    {
      ...settings,
      agentPermissionFolders: canonicalFolders
    },
    {
      ...target,
      cwd: resolvedCwd,
      projectRootPath: resolvedProjectRoot ?? target.projectRootPath
    },
    options?.explicitChoice
  )
}

/**
 * Resolves scoped permission on the host and returns a derived settings slice with that permission
 * applied for `agent`, leaving the original settings untouched.
 */
export async function applyScopedAgentPermissionSettingsOnHost<T extends AgentPermissionSettings>(
  agent: TuiAgent,
  settings: T,
  target?: AgentPermissionScopeTarget | null,
  options?: HostScopedPermissionOptions
): Promise<{ settings: T; resolved: ResolvedScopedAgentPermission }> {
  const resolved = await resolveScopedAgentPermissionOnHost(agent, settings, target, options)
  if (!hasTypedAgentPermission(settings) || !resolved.scopeOrigin) {
    return { settings, resolved }
  }
  return {
    settings: settingsWithResolvedScopedPermission(agent, settings, resolved),
    resolved
  }
}
