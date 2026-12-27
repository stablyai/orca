import { userInfo } from 'node:os'
import {
  readNonInteractiveLoginShellVariables,
  resolveLoginShellEnvironment
} from '../../shell-environment/login-shell-environment'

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

function resolveLoginShell(): string {
  const candidate = process.env.SHELL || userInfo().shell || '/bin/sh'
  if (!candidate.startsWith('/') || candidate.includes('\\') || hasControlCharacter(candidate)) {
    return '/bin/sh'
  }
  return candidate
}

/** SSH hosts may lack profile-only agent homes; adopt them before installers choose paths. */
export async function adoptLoginShellAgentHomes(
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  if (process.platform === 'win32') {
    return
  }
  const shell = resolveLoginShell()
  const missing = () => AGENT_HOME_ENV_NAMES.filter((name) => !env[name])
  const adopt = (shellEnv: NodeJS.ProcessEnv | null): void => {
    for (const name of missing()) {
      const value = normalizeAgentHome(shellEnv?.[name]?.split(/\r?\n/, 1)[0] ?? '')
      if (value) {
        env[name] = value
      }
    }
  }
  if (missing().length > 0) {
    // First, so a folder already in use never changes to one an interactive file sets.
    adopt(
      await readNonInteractiveLoginShellVariables(shell, missing(), {
        maxValueLength: AGENT_HOME_MAX_LENGTH,
        timeoutMs: AGENT_HOME_PROBE_TIMEOUT_MS
      })
    )
  }
  if (missing().length > 0) {
    adopt(
      await resolveLoginShellEnvironment({
        shellOverride: shell,
        timeoutMs: AGENT_HOME_PROBE_TIMEOUT_MS
      })
    )
  }
}
