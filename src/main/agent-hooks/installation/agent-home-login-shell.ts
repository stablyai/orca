import { basename } from 'node:path'
import { userInfo } from 'node:os'
import { runProcess } from '@orca/process-host'

const AGENT_HOME_MAX_LENGTH = 4096
const AGENT_HOME_PROBE_TIMEOUT_MS = 8_000
const PROBE_START = '__ORCA_AGENT_HOME_START__'
const PROBE_END = '__ORCA_AGENT_HOME_END__'

type AgentHomeEnvName = 'GROK_HOME' | 'KIRO_HOME'
type LoginShellAgentHomeProbe =
  | { status: 'set'; value: string }
  | { status: 'unset' }
  | { status: 'unknown' }

function defaultAgentHome(home: string, dirName: string): string {
  return `${home.replace(/\/+$/, '') || home}/${dirName}`
}

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0)
    return code <= 0x1f || code === 0x7f
  })
}

function normalizeAgentHome(candidate: string): string | null {
  if (
    candidate.length === 0 ||
    candidate.length > AGENT_HOME_MAX_LENGTH ||
    candidate !== candidate.trim() ||
    !candidate.startsWith('/') ||
    candidate.includes('\\') ||
    hasControlCharacter(candidate)
  ) {
    return null
  }
  return candidate.replace(/\/+$/, '') || '/'
}

function resolveLoginShell(env: NodeJS.ProcessEnv = process.env): string {
  const candidate = env.SHELL || userInfo().shell || '/bin/sh'
  if (!candidate.startsWith('/') || candidate.includes('\\') || hasControlCharacter(candidate)) {
    return '/bin/sh'
  }
  return candidate
}

async function probeLoginShellAgentHome(
  envName: AgentHomeEnvName,
  options?: { signal?: AbortSignal; timeoutMs?: number; shell?: string }
): Promise<LoginShellAgentHomeProbe> {
  const signal = options?.signal
  const timeoutMs = options?.timeoutMs ?? AGENT_HOME_PROBE_TIMEOUT_MS
  if (signal?.aborted || timeoutMs <= 0) {
    return { status: 'unknown' }
  }
  try {
    const shell = options?.shell ?? resolveLoginShell()
    const shellName = basename(shell)
    const mode = shellName === 'sh' || shellName === 'dash' ? '-c' : '-lc'
    const command =
      `printf '%s\\n' '${PROBE_START}'; ` +
      `printenv ${envName} | head -c ${AGENT_HOME_MAX_LENGTH + 1}; ` +
      `printf '\\n%s\\n' '${PROBE_END}'`
    // Read profile overrides used by agent login-shell PTYs.
    const result = await runProcess({
      program: shell,
      args: [mode, command],
      timeoutMs,
      maxOutputBytes: AGENT_HOME_MAX_LENGTH * 2,
      ...(signal ? { signal } : {})
    })
    if (signal?.aborted || result.timedOut || result.code !== 0) {
      return { status: 'unknown' }
    }
    const startToken = `${PROBE_START}\n`
    const endToken = `\n${PROBE_END}`
    const startIndex = result.stdout.lastIndexOf(startToken)
    const endIndex =
      startIndex === -1 ? -1 : result.stdout.indexOf(endToken, startIndex + startToken.length)
    if (startIndex === -1 || endIndex === -1) {
      return { status: 'unknown' }
    }
    const raw = result.stdout.slice(startIndex + startToken.length, endIndex).replace(/\r?\n$/, '')
    if (raw.length === 0) {
      return { status: 'unset' }
    }
    const normalized = normalizeAgentHome(raw)
    return normalized ? { status: 'set', value: normalized } : { status: 'unknown' }
  } catch {
    return { status: 'unknown' }
  }
}

async function readLoginShellAgentHome(
  envName: AgentHomeEnvName,
  signal?: AbortSignal
): Promise<string | null> {
  const probe = await probeLoginShellAgentHome(envName, { signal })
  signal?.throwIfAborted()
  return probe.status === 'set' ? probe.value : null
}

export async function resolveLoginShellGrokHome(
  home: string,
  signal?: AbortSignal
): Promise<string> {
  return (await readLoginShellAgentHome('GROK_HOME', signal)) ?? defaultAgentHome(home, '.grok')
}

export async function resolveLoginShellKiroHome(
  home: string,
  signal?: AbortSignal
): Promise<string> {
  return (await readLoginShellAgentHome('KIRO_HOME', signal)) ?? defaultAgentHome(home, '.kiro')
}

/**
 * SSH hosts may lack profile-only agent homes; adopt them before installers choose paths.
 * Returns false if any probe failed, timed out, was aborted, or returned an unusable value.
 */
export async function adoptLoginShellAgentHomes(
  env: NodeJS.ProcessEnv = process.env,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<boolean> {
  if (process.platform === 'win32') {
    return true
  }
  const signal = options?.signal
  const shell = resolveLoginShell(env)
  const names: AgentHomeEnvName[] = ['GROK_HOME', 'KIRO_HOME']
  const results = await Promise.all(
    names
      .filter((name) => !env[name])
      .map(async (name) => {
        const probe = await probeLoginShellAgentHome(name, { ...options, shell })
        if (signal?.aborted) {
          return false
        }
        if (probe.status === 'set' && !env[name]) {
          env[name] = probe.value
          return true
        }
        return probe.status === 'unset' || Boolean(env[name])
      })
  )
  return !signal?.aborted && results.every(Boolean)
}
