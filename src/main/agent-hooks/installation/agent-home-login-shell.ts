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

export type LoginShellAgentHomeProbe =
  | { status: 'set'; value: string }
  | { status: 'unset' }
  | { status: 'unknown' }

export type LoginShellAgentHomeProbeResult = {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
  outputTruncated?: boolean
}

export function parseLoginShellAgentHomeProbeResult(
  result: LoginShellAgentHomeProbeResult
): LoginShellAgentHomeProbe {
  if (result.timedOut || result.outputTruncated || result.signal !== null) {
    return { status: 'unknown' }
  }
  if (result.code === 1) {
    return result.stdout.length === 0 && result.stderr.length === 0
      ? { status: 'unset' }
      : { status: 'unknown' }
  }
  if (result.code !== 0 || result.stdout.length === 0) {
    return { status: 'unknown' }
  }
  if (result.stdout === '\n' || result.stdout === '\r\n') {
    return result.stderr.length === 0 ? { status: 'unset' } : { status: 'unknown' }
  }
  const normalized = normalizeAgentHome(result.stdout.replace(/\r?\n$/, ''))
  return normalized ? { status: 'set', value: normalized } : { status: 'unknown' }
}

async function probeLoginShellAgentHomeForBirthProof(
  envName: AgentHomeEnvName,
  options: { signal?: AbortSignal; timeoutMs?: number }
): Promise<LoginShellAgentHomeProbe> {
  const signal = options.signal
  const timeoutMs = options.timeoutMs ?? AGENT_HOME_PROBE_TIMEOUT_MS
  if (signal?.aborted || timeoutMs <= 0) {
    return { status: 'unknown' }
  }
  try {
    const shell = resolveLoginShell()
    const shellName = basename(shell)
    const mode = shellName === 'sh' || shellName === 'dash' ? '-c' : '-lc'
    const result = await runProcess({
      program: shell,
      args: [mode, `printenv ${envName}`],
      timeoutMs,
      maxOutputBytes: AGENT_HOME_MAX_LENGTH * 2,
      killOnOutputLimit: true,
      ...(signal ? { signal } : {})
    })
    if (signal?.aborted) {
      return { status: 'unknown' }
    }
    return parseLoginShellAgentHomeProbeResult(result)
  } catch {
    return { status: 'unknown' }
  }
}

/**
 * Birth-proof variant of `adoptLoginShellAgentHomes`: runs the same probe within the deadline,
 * never mutates `env` after abort, and returns false when any probe outcome is unknown.
 */
export async function adoptLoginShellAgentHomesForBirthProof(
  env: NodeJS.ProcessEnv = process.env,
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<boolean> {
  if (process.platform === 'win32') {
    return true
  }
  const signal = options.signal
  const names: AgentHomeEnvName[] = ['GROK_HOME', 'KIRO_HOME']
  const results = await Promise.all(
    names
      .filter((name) => !env[name])
      .map(async (name) => {
        const probe = await probeLoginShellAgentHomeForBirthProof(name, options)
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
