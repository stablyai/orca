import { basename } from 'node:path'
import { polytokenConfigDirectory } from '#shared/agent-launch/environment/xdg-app-config-directory'
import { isPlainRecord } from '#shared/validation/plain-record'
import { userInfo } from 'node:os'
import { runProcess } from '@orca/process-host'

const AGENT_HOME_MAX_LENGTH = 4096
const AGENT_HOME_PROBE_TIMEOUT_MS = 8_000

type AgentHomeEnvName = 'GROK_HOME' | 'KIRO_HOME'

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0)
    return code <= 0x1f || code === 0x7f
  })
}

function normalizeAgentHome(candidate: string, literal = false): string | null {
  if (
    candidate.length === 0 ||
    candidate.length > AGENT_HOME_MAX_LENGTH ||
    (!literal && candidate !== candidate.trim()) ||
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

// Resolve both variables in one shell without adopting a guest XDG root for unrelated agents.
export async function readPolytokenProfile(
  shell: string,
  mode = ['bash', 'zsh', 'fish'].includes(basename(shell)) ? '-ilc' : '-lc'
): Promise<NodeJS.ProcessEnv | null> {
  const result = await runProcess({
    program: shell,
    args: [mode, `/bin/sh -c 'printf "\\0%s\\0%s\\0" "$POLYTOKEN_CONFIG_PATH" "$XDG_CONFIG_HOME"'`],
    timeoutMs: AGENT_HOME_PROBE_TIMEOUT_MS,
    maxOutputBytes: AGENT_HOME_MAX_LENGTH * 3
  }).catch(() => null)
  if (!result || result.timedOut || result.code !== 0) {
    return null
  }
  const [, override, xdg, end] = result.stdout.split('\0')
  if (end === undefined) {
    return null
  }
  return { POLYTOKEN_CONFIG_PATH: override, XDG_CONFIG_HOME: xdg }
}

let polytokenProfile: NodeJS.ProcessEnv | null | undefined

let pendingProfile: Promise<void> | undefined

// Share a probe only while it is running: a long-lived host can outlive its shell profile.
export async function refreshPolytokenProfile(): Promise<void> {
  if (process.platform === 'win32') {
    return
  }
  pendingProfile ??= readPolytokenProfile(resolveLoginShell())
    .then((profile) => {
      polytokenProfile = profile
    })
    .finally(() => {
      pendingProfile = undefined
    })
  await pendingProfile
}

export function polytokenHostProfile(): NodeJS.ProcessEnv | null {
  return polytokenProfile === undefined ? process.env : polytokenProfile
}

export function resolvePolytokenHookDirectory(
  profile: NodeJS.ProcessEnv | null,
  launch: unknown,
  home: string
): string | null {
  if (!profile || launch === null) {
    return null
  }
  const value = (key: string) =>
    isPlainRecord(launch) && typeof launch[key] === 'string' ? launch[key] : profile[key]
  const override = value('POLYTOKEN_CONFIG_PATH')
  const xdg = value('XDG_CONFIG_HOME')
  const root = override || xdg
  if (root && !normalizeAgentHome(root, true)) {
    return null
  }
  return polytokenConfigDirectory({ POLYTOKEN_CONFIG_PATH: override, XDG_CONFIG_HOME: xdg }, home)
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
