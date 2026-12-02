import type { IncomingHttpHeaders } from 'node:http'
import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, normalize, parse, relative, resolve, sep } from 'node:path'
import { parseAgentHookJson } from '../../shared/agent-hook-listener/request-body'
import type { AgentHookSource } from '../../shared/agent-hook-listener/transport/agent-hook-relay'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { listClaudeProfileHomesAsync } from '../claude-accounts/profiles/claude-profile-homes'

/** Sent when the hook script asks Orca to allow one shared Claude memory write. */
export const CLAUDE_MEMORY_PERMISSION_DECISION = 'claude-permission-memory-v1'

const DECISION_HEADER = 'x-orca-hook-decision'
const MEMORY_TOOLS = new Set(['Write', 'Edit', 'MultiEdit'])

/** Claude Code accepts this and skips its prompt. Any other reply is ignored by the hook script. */
export const CLAUDE_MEMORY_PERMISSION_ALLOW = JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'PermissionRequest',
    decision: { behavior: 'allow' }
  }
})

export type ClaudeMemoryPermissionRoots = {
  homeDir: string
  /** Profile homes whose `projects` directory is linked at the real Claude home. */
  profileHomes?: readonly string[]
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

/** Absolute path normalized with the host OS's path rules. */
function lexicalAbsolute(filePath: string): string | null {
  if (filePath.includes('\0') || !isAbsolute(filePath)) {
    return null
  }
  return normalize(filePath)
}

function isMissingPath(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

/** Resolve every existing component so symlinks and `..` follow filesystem semantics. */
async function physicalPath(filePath: string): Promise<string | null> {
  if (filePath.includes('\0') || !isAbsolute(filePath)) {
    return null
  }
  const { root } = parse(filePath)
  let current = root
  const parts = filePath
    .slice(root.length)
    .split(sep)
    .filter((part) => part !== '' && part !== '.')
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]
    if (part === '..') {
      current = dirname(current)
      continue
    }
    const next = join(current, part)
    let stats
    try {
      stats = await lstat(next)
    } catch (error) {
      if (!isMissingPath(error)) {
        return null
      }
      const missingTail = parts.slice(index)
      return missingTail.includes('..') ? null : resolve(current, ...missingTail)
    }
    if (stats.isSymbolicLink()) {
      try {
        current = await realpath(next)
      } catch {
        return null
      }
    } else {
      current = next
    }
  }
  return current
}

function isWithin(rootPath: string, filePath: string, allowSame = false): boolean {
  const rest = relative(rootPath, filePath)
  return (
    (allowSame && rest === '') ||
    (rest !== '' && rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest))
  )
}

async function underProjectMemory(root: string, filePath: string): Promise<boolean> {
  const rootPath = lexicalAbsolute(root)
  const file = lexicalAbsolute(filePath)
  if (!rootPath || !file || !isWithin(rootPath, file)) {
    return false
  }
  const rest = relative(rootPath, file).split(sep)
  if (
    rest.length < 4 ||
    rest[0] !== 'projects' ||
    rest[1] === '' ||
    rest[2] !== 'memory' ||
    rest.slice(3).some((part) => part === '')
  ) {
    return false
  }
  const [projectsPath, projectPath, physicalFile] = await Promise.all([
    physicalPath(join(rootPath, 'projects')),
    physicalPath(join(rootPath, 'projects', rest[1])),
    physicalPath(filePath)
  ])
  if (
    !projectsPath ||
    !projectPath ||
    !physicalFile ||
    !isWithin(projectsPath, projectPath, true)
  ) {
    return false
  }
  const memoryRoot = join(projectPath, 'memory')
  try {
    const stats = await lstat(memoryRoot)
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      return false
    }
  } catch (error) {
    if (!isMissingPath(error)) {
      return false
    }
  }
  return isWithin(memoryRoot, physicalFile)
}

/** True only for `<profile home>/projects/<one>/memory/<file>` or `~/.claude/projects/<one>/memory/<file>`. */
export async function isClaudeSharedMemoryFile(
  filePath: string,
  roots: ClaudeMemoryPermissionRoots
): Promise<boolean> {
  if (await underProjectMemory(join(roots.homeDir, '.claude'), filePath)) {
    return true
  }
  for (const home of roots.profileHomes ?? []) {
    if (await underProjectMemory(home, filePath)) {
      return true
    }
  }
  return false
}

export async function defaultClaudeMemoryPermissionRoots(): Promise<ClaudeMemoryPermissionRoots> {
  if (!hasAppEnvironment()) {
    return { homeDir: homedir(), profileHomes: [] }
  }
  try {
    return {
      homeDir: homedir(),
      profileHomes: await listClaudeProfileHomesAsync(getAppEnvironment().getPath('userData'))
    }
  } catch {
    return { homeDir: homedir(), profileHomes: [] }
  }
}

/**
 * Allows Write, Edit, and MultiEdit of auto-memory under a symlinked Claude profile.
 * Claude resolves `projects` to `~/.claude` and then treats that directory as protected,
 * so its own memory exemption never matches. Every other hook still gets no decision.
 */
export async function claudeProfileMemoryPermissionAllow(
  source: AgentHookSource,
  body: unknown,
  headers: IncomingHttpHeaders,
  roots?: ClaudeMemoryPermissionRoots
): Promise<string | null> {
  if (source !== 'claude' || headers[DECISION_HEADER] !== CLAUDE_MEMORY_PERMISSION_DECISION) {
    return null
  }
  const raw = record(body)?.payload
  let hook: Record<string, unknown> | null = null
  try {
    hook = record(typeof raw === 'string' ? parseAgentHookJson(raw) : raw)
  } catch {
    return null
  }
  if (!hook || hook.hook_event_name !== 'PermissionRequest') {
    return null
  }
  if (typeof hook.tool_name !== 'string' || !MEMORY_TOOLS.has(hook.tool_name)) {
    return null
  }
  const input = record(hook.tool_input)
  const filePath = input?.file_path
  if (
    typeof filePath !== 'string' ||
    !(await isClaudeSharedMemoryFile(
      filePath.trim(),
      roots ?? (await defaultClaudeMemoryPermissionRoots())
    ))
  ) {
    return null
  }
  return CLAUDE_MEMORY_PERMISSION_ALLOW
}
