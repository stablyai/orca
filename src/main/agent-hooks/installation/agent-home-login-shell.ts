import { basename } from 'node:path'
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

let loginHomesReady: Promise<void> | undefined

export function pendingLoginShellAgentHomes(): Promise<void> | undefined {
  return loginHomesReady
}

/** SSH hosts may lack profile-only agent homes; adopt them before installers choose paths. */
export function adoptLoginShellAgentHomes(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const ready = resolveAgentHomes(env)
  if (env === process.env) {
    loginHomesReady = ready
  }
  return ready
}

async function resolveAgentHomes(env: NodeJS.ProcessEnv): Promise<void> {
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
