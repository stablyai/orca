import { basename } from 'node:path'
import { userInfo } from 'node:os'
import { runProcess } from '@orca/process-host'

const AGENT_HOME_MAX_LENGTH = 4096
const AGENT_HOME_PROBE_TIMEOUT_MS = 8_000

type AgentHomeEnvName = 'GROK_HOME' | 'KIRO_HOME'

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

function resolveLoginShell(): string {
  const candidate = process.env.SHELL || userInfo().shell || '/bin/sh'
  if (!candidate.startsWith('/') || candidate.includes('\\') || hasControlCharacter(candidate)) {
    return '/bin/sh'
  }
  return candidate
}

async function readLoginShellAgentHome(
  envName: AgentHomeEnvName,
  signal?: AbortSignal
): Promise<string | null> {
  try {
    const shell = resolveLoginShell()
    const shellName = basename(shell)
    const mode = shellName === 'sh' || shellName === 'dash' ? '-c' : '-lc'
    // Read profile overrides used by agent login-shell PTYs.
    const result = await runProcess({
      program: shell,
      args: [mode, `printenv ${envName} | head -c ${AGENT_HOME_MAX_LENGTH + 1}`],
      timeoutMs: AGENT_HOME_PROBE_TIMEOUT_MS,
      maxOutputBytes: AGENT_HOME_MAX_LENGTH * 2,
      ...(signal ? { signal } : {})
    })
    signal?.throwIfAborted()
    if (result.timedOut || result.code !== 0) {
      return null
    }
    return normalizeAgentHome(result.stdout.split(/\r?\n/, 1)[0] ?? '')
  } catch {
    signal?.throwIfAborted()
    return null
  }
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

/** SSH hosts may lack profile-only agent homes; adopt them before installers choose paths. */
export async function adoptLoginShellAgentHomes(
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  if (process.platform === 'win32') {
    return
  }
  const names: AgentHomeEnvName[] = ['GROK_HOME', 'KIRO_HOME']
  await Promise.all(
    names
      .filter((name) => !env[name])
      .map(async (name) => {
        const value = await readLoginShellAgentHome(name)
        if (value && !env[name]) {
          env[name] = value
        }
      })
  )
}

export type LoginShellAgentHomeAdoptResult = 'adopted' | 'home_unknown' | 'timeout' | 'error'

type LoginShellAgentHomeProbe =
  | { status: 'set'; value: string }
  | { status: 'unset' }
  | { status: 'home_unknown' | 'timeout' | 'error' }

async function probeLoginShellAgentHomeForBirthProof(
  envName: AgentHomeEnvName,
  options: { signal?: AbortSignal; timeoutMs?: number }
): Promise<LoginShellAgentHomeProbe> {
  const signal = options.signal
  const timeoutMs = options.timeoutMs ?? AGENT_HOME_PROBE_TIMEOUT_MS
  if (signal?.aborted || timeoutMs <= 0) {
    return { status: 'timeout' }
  }
  try {
    const shell = resolveLoginShell()
    const shellName = basename(shell)
    const mode = shellName === 'sh' || shellName === 'dash' ? '-c' : '-lc'
    const result = await runProcess({
      program: shell,
      args: [mode, `printenv ${envName} | head -c ${AGENT_HOME_MAX_LENGTH + 1}`],
      timeoutMs,
      maxOutputBytes: AGENT_HOME_MAX_LENGTH * 2,
      ...(signal ? { signal } : {})
    })
    if (signal?.aborted || result.timedOut) {
      return { status: 'timeout' }
    }
    if (result.code !== 0) {
      return { status: 'home_unknown' }
    }
    const firstLine = result.stdout.split(/\r?\n/, 1)[0] ?? ''
    if (firstLine.length === 0) {
      return { status: 'unset' }
    }
    const normalized = normalizeAgentHome(firstLine)
    return normalized ? { status: 'set', value: normalized } : { status: 'home_unknown' }
  } catch {
    return { status: signal?.aborted ? 'timeout' : 'error' }
  }
}

/**
 * Birth-proof variant of `adoptLoginShellAgentHomes`: runs the same probe within the deadline,
 * never mutates `env` after abort, and preserves timeout, error, and unknown causes.
 */
export async function adoptLoginShellAgentHomesForBirthProof(
  env: NodeJS.ProcessEnv = process.env,
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<LoginShellAgentHomeAdoptResult> {
  if (process.platform === 'win32') {
    return 'adopted'
  }
  const signal = options.signal
  const names: AgentHomeEnvName[] = ['GROK_HOME', 'KIRO_HOME']
  const results = await Promise.all(
    names
      .filter((name) => !env[name])
      .map(async (name): Promise<LoginShellAgentHomeAdoptResult> => {
        const probe = await probeLoginShellAgentHomeForBirthProof(name, options)
        if (signal?.aborted) {
          return 'timeout'
        }
        if (probe.status === 'set') {
          if (!env[name]) {
            env[name] = probe.value
          }
          return 'adopted'
        }
        return probe.status === 'unset' || Boolean(env[name]) ? 'adopted' : probe.status
      })
  )
  if (signal?.aborted || results.includes('timeout')) {
    return 'timeout'
  }
  return results.includes('error')
    ? 'error'
    : results.includes('home_unknown')
      ? 'home_unknown'
      : 'adopted'
}
