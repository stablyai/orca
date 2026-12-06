import { basename } from 'node:path'
import { userInfo } from 'node:os'
import { runProcess } from '@orca/process-host'

const AGENT_HOME_MAX_LENGTH = 4096
const AGENT_HOME_PROBE_MAX_OUTPUT_BYTES = 64 * 1024
const AGENT_HOME_PROBE_TIMEOUT_MS = 8_000
const AGENT_HOME_START_MARKER = '__ORCA_AGENT_HOME__='
const AGENT_HOME_END_MARKER = '__ORCA_AGENT_HOME_END__'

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

/** Extract and validate the marker-framed value emitted after any login-profile stdout noise. */
export function extractLoginShellAgentHome(stdout: string): string | null {
  // Match the start marker only at a line boundary so marker text inside a valid path is preserved.
  const lfStart = stdout.lastIndexOf(`\n${AGENT_HOME_START_MARKER}`)
  let valueStart = -1
  if (lfStart !== -1) {
    valueStart = lfStart + 1 + AGENT_HOME_START_MARKER.length
  } else if (stdout.startsWith(AGENT_HOME_START_MARKER)) {
    valueStart = AGENT_HOME_START_MARKER.length
  }
  if (valueStart === -1) {
    return null
  }

  // Use the final closing delimiter so an embedded end marker in a multiline value cannot bypass
  // newline rejection.
  const lfEnd = stdout.lastIndexOf(`\n${AGENT_HOME_END_MARKER}`)
  const crlfEnd = stdout.lastIndexOf(`\r\n${AGENT_HOME_END_MARKER}`)
  let markerEnd = -1
  let isCrlf = false
  if (crlfEnd >= valueStart && crlfEnd + 1 === lfEnd) {
    markerEnd = crlfEnd
    isCrlf = true
  } else if (lfEnd >= valueStart) {
    markerEnd = lfEnd
  }
  if (markerEnd === -1) {
    return null
  }

  // Strip only the single trailing terminator matching the framing line ending so a trailing CR
  // belonging to the environment value itself is still rejected by normalizeAgentHome.
  const raw = stdout.slice(valueStart, markerEnd)
  const lineEnding = isCrlf ? '\r\n' : '\n'
  const rawValue = raw.endsWith(lineEnding) ? raw.slice(0, -lineEnding.length) : raw
  return normalizeAgentHome(rawValue)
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
    // Frame printenv output with markers so login-profile banners cannot hide or spoof the value.
    const probeCommand =
      `printf '\\n${AGENT_HOME_START_MARKER}'; ` +
      `printenv ${envName} | head -c ${AGENT_HOME_MAX_LENGTH + 1}; ` +
      `printf '\\n${AGENT_HOME_END_MARKER}\\n'`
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
