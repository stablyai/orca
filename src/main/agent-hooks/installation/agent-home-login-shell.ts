import { basename } from 'node:path'
import { userInfo } from 'node:os'
import { runProcess } from '@orca/process-host'

const AGENT_HOME_MAX_LENGTH = 4096
const AGENT_HOME_PROBE_MAX_OUTPUT_BYTES = 64 * 1024
const AGENT_HOME_PROBE_TIMEOUT_MS = 8_000
// NUL cannot appear in POSIX environment values, so NUL-prefixed markers cannot collide with
// embedded marker text or trailing CR bytes inside the variable value.
const AGENT_HOME_START_MARKER = '\0__ORCA_AGENT_HOME__='
const AGENT_HOME_END_MARKER = '\0__ORCA_AGENT_HOME_END__'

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

/** Extract and validate the NUL-framed value emitted after any login-profile stdout noise. */
export function extractLoginShellAgentHome(stdout: string): string | null {
  const markerStart = stdout.lastIndexOf(AGENT_HOME_START_MARKER)
  if (markerStart === -1) {
    return null
  }
  const valueStart = markerStart + AGENT_HOME_START_MARKER.length
  const markerEnd = stdout.indexOf(AGENT_HOME_END_MARKER, valueStart)
  if (markerEnd === -1) {
    return null
  }

  const afterEndMarker = stdout.slice(markerEnd + AGENT_HOME_END_MARKER.length)
  const isCrlf = afterEndMarker.startsWith('\r\n')
  if (!isCrlf && !afterEndMarker.startsWith('\n')) {
    return null
  }

  // Require printenv's complete trailing line ending matching the frame's line ending so truncated
  // values (including ones ending in CR) and unset variables are rejected.
  const lineEnding = isCrlf ? '\r\n' : '\n'
  const raw = stdout.slice(valueStart, markerEnd)
  if (!raw.endsWith(lineEnding)) {
    return null
  }
  return normalizeAgentHome(raw.slice(0, -lineEnding.length))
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
    // Frame printenv output with NUL-prefixed markers so login-profile banners cannot hide or
    // spoof the value, and marker text inside the value cannot collide with the framing.
    const probeCommand =
      `printf '\\0__ORCA_AGENT_HOME__='; ` +
      `printenv ${envName} | head -c ${AGENT_HOME_MAX_LENGTH + 1}; ` +
      `printf '\\0__ORCA_AGENT_HOME_END__\\n'`
    const result = await runProcess({
      program: shell,
      args: [mode, probeCommand],
      timeoutMs: AGENT_HOME_PROBE_TIMEOUT_MS,
      maxOutputBytes: AGENT_HOME_PROBE_MAX_OUTPUT_BYTES,
      ...(signal ? { signal } : {})
    })
    signal?.throwIfAborted()
    if (result.timedOut || result.code !== 0) {
      return null
    }
    return extractLoginShellAgentHome(result.stdout)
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
