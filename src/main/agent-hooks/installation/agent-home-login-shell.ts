import { basename } from 'node:path'
import { runProcess } from '@orca/process-host'
import { polytokenConfigDirectory } from '#shared/agent-launch/environment/xdg-app-config-directory'
import { isPlainRecord } from '#shared/validation/plain-record'
import { userInfo } from 'node:os'
import { readNonInteractiveShellVariables } from '../../shell-environment/login-shell-environment'

const AGENT_HOME_MAX_LENGTH = 4096
const AGENT_HOME_PROBE_TIMEOUT_MS = 8_000

const AGENT_HOME_ENV_NAMES = ['GROK_HOME', 'KIRO_HOME'] as const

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

function accountShell(): string | null {
  try {
    return userInfo().shell
  } catch {
    // A container can run as a user ID that has no account.
    return null
  }
}

function resolveLoginShell(): string {
  const candidate = process.env.SHELL || accountShell() || '/bin/sh'
  if (!candidate.startsWith('/') || candidate.includes('\\') || hasControlCharacter(candidate)) {
    return '/bin/sh'
  }
  return candidate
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
  const names = AGENT_HOME_ENV_NAMES.filter((name) => !env[name])
  if (names.length === 0) {
    return
  }
  const shell = resolveLoginShell()
  const shellName = basename(shell)
  // Not interactive: a slow interactive file, or one that starts another shell, would lose the answer.
  const shellEnv = await readNonInteractiveShellVariables(shell, names, {
    mode: shellName === 'sh' || shellName === 'dash' ? '-c' : '-lc',
    timeoutMs: AGENT_HOME_PROBE_TIMEOUT_MS
  })
  for (const name of names) {
    const value = normalizeAgentHome(shellEnv?.[name]?.split(/\r?\n/, 1)[0] ?? '')
    if (value && !env[name]) {
      env[name] = value
    }
  }
}
