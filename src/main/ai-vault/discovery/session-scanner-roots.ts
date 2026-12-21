import { claudeProfileHistoryDirs } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../../shared/file-access/absolute-dir-override'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { WSL_CODEX_RUNTIME_HOME_SEGMENTS } from '../../pty/shell-startup/codex-home-wsl-env'
import { ompProfileSessionsDirs, resolveOmpSessionsDir } from '../scanners/omp/omp-session-root'

/** Where each transcript agent's session tree sits under a home dir (host or WSL guest). */
export const AGENT_SESSION_HOME_SEGMENTS = {
  claude: [['.claude', 'projects']],
  // Orca's retired WSL CODEX_HOME first: Orca-launched sessions were filed there.
  codex: [
    [...WSL_CODEX_RUNTIME_HOME_SEGMENTS, 'sessions'],
    ['.codex', 'sessions']
  ],
  copilot: [['.copilot', 'session-state']],
  grok: [['.grok', 'sessions']],
  'grok-agent-host': [['.grok', 'agent-host', 'projects']],
  // Grok Build desktop ignores GROK_HOME.
  'grok-agent-host-daemon': [['.grok', 'agent-host-daemon', 'projects']],
  omp: [['.omp', 'agent', 'sessions']],
  pi: [['.pi', 'agent', 'sessions']]
} as const satisfies Record<string, readonly (readonly string[])[]>

export type SessionHomeAgent = keyof typeof AGENT_SESSION_HOME_SEGMENTS

/** Prefer the live config home while retaining default-home history from before the override. */
export function claudeProjectsHostDirs(): string[] {
  const defaultHome = join(homedir(), '.claude')
  return uniqueDirs([
    join(resolveAbsoluteDirOverride(process.env.CLAUDE_CONFIG_DIR, defaultHome), 'projects'),
    join(defaultHome, 'projects')
  ])
}

export function codexHomeSessionsDir(): string {
  return join(
    resolveAbsoluteDirOverride(process.env.CODEX_HOME, join(homedir(), '.codex')),
    'sessions'
  )
}

export function copilotSessionsHostDirs(): string[] {
  const defaultHome = join(homedir(), '.copilot')
  return [join(resolveAbsoluteDirOverride(process.env.COPILOT_HOME, defaultHome), 'session-state')]
}

// Discovery and transcript path validation must agree on local, account and WSL roots.
export function claudeProjectsRootDirs(args: {
  claudeProjectsDir?: string
  wslHomeDirs?: readonly string[]
  /** Passed in by a scan worker, which has no account router of its own. */
  claudeProfileProjectsDirs?: readonly string[]
}): string[] {
  return uniqueDirs([
    ...(args.claudeProjectsDir ? [args.claudeProjectsDir] : claudeProjectsHostDirs()),
    ...wslHomeSessionDirs('claude', args.wslHomeDirs ?? []),
    ...(args.claudeProfileProjectsDirs ?? claudeProfileHistoryDirs('projects'))
  ])
}

export function wslHomeSessionDirs(
  agent: SessionHomeAgent,
  wslHomeDirs: readonly string[],
  joinUnderHome: (home: string, ...segments: string[]) => string = join
): string[] {
  return wslHomeDirs.flatMap((homeDir) =>
    AGENT_SESSION_HOME_SEGMENTS[agent].map((segments) => joinUnderHome(homeDir, ...segments))
  )
}

export function uniqueDirs(dirs: readonly string[]): string[] {
  return dirs.filter((dir, index) => dirs.indexOf(dir) === index)
}

/** Maps the first spelling of each directory to the later roots that resolve (symlink or junction) to it. */
export async function realDirAliases(dirs: readonly string[]): Promise<Map<string, string[]>> {
  // WSL roots are touched only through the transcript gate; a missing root keeps its own spelling.
  const keys = await Promise.all(
    dirs.map(async (dir) => (isWslUncPath(dir) ? dir : realpath(dir).catch(() => dir)))
  )
  const aliases = new Map<string, string[]>()
  for (const [index, dir] of dirs.entries()) {
    const first = dirs[keys.indexOf(keys[index])]
    if (first === dir) {
      aliases.set(dir, aliases.get(dir) ?? [])
    } else {
      aliases.get(first)?.push(dir)
    }
  }
  return aliases
}

// Use these same roots for discovery, transcript path validation and native chat ID lookup.
export function ompSessionsRootDirs(args: {
  ompSessionsDir?: string
  wslHomeDirs?: readonly string[]
}): string[] {
  return uniqueDirs(
    [
      resolveOmpSessionsDir({ sessionsDir: args.ompSessionsDir }),
      // An explicit sessions dir pins one location.
      ...(args.ompSessionsDir === undefined ? ompProfileSessionsDirs() : []),
      ...wslHomeSessionDirs('omp', normalizedWslHomeDirs(args.wslHomeDirs))
    ]
      // Reject empty roots: normalizing OMP_CODING_AGENT_DIR=/ can otherwise allowlist the process cwd.
      .filter((rootDir) => rootDir.trim().length > 0)
  )
}

export function piSessionsRootDirs(args: {
  piSessionsDir?: string
  wslHomeDirs?: readonly string[]
}): string[] {
  const hostSessionsDir =
    args.piSessionsDir !== undefined
      ? args.piSessionsDir
      : join(
          resolveAbsoluteDirOverride(
            process.env.PI_CODING_AGENT_DIR,
            join(homedir(), '.pi', 'agent')
          ),
          'sessions'
        )
  return uniqueDirs(
    [hostSessionsDir, ...wslHomeSessionDirs('pi', normalizedWslHomeDirs(args.wslHomeDirs))].filter(
      (rootDir) => rootDir.trim().length > 0
    )
  )
}

export function normalizedWslHomeDirs(homeDirs: readonly string[] | undefined): string[] {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const homeDir of homeDirs ?? []) {
    const trimmed = homeDir.trim()
    if (!trimmed || seen.has(trimmed)) {
      continue
    }
    seen.add(trimmed)
    unique.push(trimmed)
  }
  return unique
}

export function sessionRootDirs(
  hostRootDir: string,
  wslHomeDirs: readonly string[],
  segments: readonly string[]
): string[] {
  return [hostRootDir, ...wslHomeDirs.map((homeDir) => join(homeDir, ...segments))]
}
