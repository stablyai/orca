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

export async function adoptLoginShellAgentHomesForBirthProof(
  env: NodeJS.ProcessEnv,
  {
    signal,
    timeoutMs = AGENT_HOME_PROBE_TIMEOUT_MS
  }: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<boolean> {
  const names = (['GROK_HOME', 'KIRO_HOME'] as const).filter((name) => !env[name])
  if (process.platform === 'win32' || !names.length) {
    return true
  }
  if (signal?.aborted || timeoutMs <= 0) {
    return false
  }
  try {
    const shell = resolveLoginShell()
    const shellName = basename(shell)
    const mode = shellName === 'sh' || shellName === 'dash' ? '-c' : '-lc'
    // NUL cannot occur in an environment value. Keep each printenv exit status with its record.
    const command = names
      .map((name) => {
        const read =
          shellName === 'fish'
            ? `printenv ${name}; set -l _orca_s $status`
            : `_orca_s=0; printenv ${name} || _orca_s=$?`
        return `${read}; printf '${AGENT_HOME_PROBE_DONE_MARKER}\\000%s\\000' "$_orca_s"`
      })
      .join('; ')
    const result = await runProcess({
      program: shell,
      args: [mode, command],
      timeoutMs,
      maxOutputBytes: AGENT_HOME_MAX_LENGTH * 4,
      killOnOutputLimit: true,
      ...(signal ? { signal } : {})
    })
    const fields = result.stdout.split('\0')
    if (
      signal?.aborted ||
      result.code !== 0 ||
      fields.length !== names.length * 2 + 1 ||
      fields.at(-1) !== ''
    ) {
      return false
    }
    return names.every((name, index) => {
      const status = fields[index * 2 + 1]
      if (status !== '0' && status !== '1') {
        return false
      }
      const probe = parseLoginShellAgentHomeProbeResult({
        ...result,
        stdout: fields[index * 2],
        code: Number(status)
      })
      if (probe.status === 'set') {
        env[name] = probe.value
      }
      return probe.status !== 'unknown'
    })
  } catch {
    return false
  }
}
