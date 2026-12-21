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

export const AGENT_HOME_PROBE_DONE_MARKER = '__ORCA_AGENT_HOME_DONE__'

export type LoginShellAgentHomeProbe =
  | { status: 'set'; value: string }
  | { status: 'unset' | 'unknown' }

export function parseLoginShellAgentHomeProbeResult(result: {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
  outputTruncated?: boolean
}): LoginShellAgentHomeProbe {
  if (
    result.timedOut ||
    result.outputTruncated ||
    result.signal !== null ||
    result.stderr.length > 0 ||
    !result.stdout.endsWith(AGENT_HOME_PROBE_DONE_MARKER)
  ) {
    return { status: 'unknown' }
  }
  const body = result.stdout.slice(0, -AGENT_HOME_PROBE_DONE_MARKER.length)
  if (result.code === 1) {
    return body.length === 0 ? { status: 'unset' } : { status: 'unknown' }
  }
  if (result.code !== 0 || !body.endsWith('\n')) {
    return { status: 'unknown' }
  }
  const record = body.slice(0, -1)
  if (record.length === 0) {
    return { status: 'unset' }
  }
  const normalized = normalizeAgentHome(record)
  return normalized ? { status: 'set', value: normalized } : { status: 'unknown' }
}

async function probeLoginShellAgentHomeForBirthProof(
  envName: AgentHomeEnvName,
  options: { signal?: AbortSignal; timeoutMs?: number }
): Promise<LoginShellAgentHomeProbe> {
  const { signal, timeoutMs = AGENT_HOME_PROBE_TIMEOUT_MS } = options
  if (signal?.aborted || timeoutMs <= 0) {
    return { status: 'unknown' }
  }
  try {
    const shell = resolveLoginShell()
    const shellName = basename(shell)
    const mode = shellName === 'sh' || shellName === 'dash' ? '-c' : '-lc'
    // Print a completion marker after printenv so failed shell startup is never misread as unset.
    const command =
      shellName === 'fish'
        ? `printenv ${envName}; set -l _orca_s $status; printf '${AGENT_HOME_PROBE_DONE_MARKER}'; exit $_orca_s`
        : `_orca_s=0; printenv ${envName} || _orca_s=$?; printf '${AGENT_HOME_PROBE_DONE_MARKER}'; exit $_orca_s`
    const result = await runProcess({
      program: shell,
      args: [mode, command],
      timeoutMs,
      maxOutputBytes: AGENT_HOME_MAX_LENGTH * 2,
      killOnOutputLimit: true,
      ...(signal ? { signal } : {})
    })
    return signal?.aborted ? { status: 'unknown' } : parseLoginShellAgentHomeProbeResult(result)
  } catch {
    return { status: 'unknown' }
  }
}

export async function adoptLoginShellAgentHomesForBirthProof(
  env: NodeJS.ProcessEnv = process.env,
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<boolean> {
  if (process.platform === 'win32') {
    return true
  }
  const { signal } = options
  const results = await Promise.all(
    (['GROK_HOME', 'KIRO_HOME'] as const)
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
