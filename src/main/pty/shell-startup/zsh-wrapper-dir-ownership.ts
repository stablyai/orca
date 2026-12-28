/** Accept real user ZDOTDIR directories (including intentionally empty ones); reject Orca wrappers. */
import { existsSync, statSync } from 'node:fs'
import { ZSH_WRAPPER_DIR_MARKER_FILE } from './shell-templates'

type EnvLike = Record<string, string | undefined>

export function isOrcaOwnedZshWrapperDir(dir: string): boolean {
  if (!dir) {
    return false
  }
  const normalized = dir.replace(/\/+$/, '')
  return (
    existsSync(`${normalized}/${ZSH_WRAPPER_DIR_MARKER_FILE}`) ||
    normalized.endsWith('/shell-ready/zsh')
  )
}

function usableInheritedZdotdir(value: string | undefined): string | null {
  if (!value || isOrcaOwnedZshWrapperDir(value)) {
    return null
  }
  try {
    return statSync(value).isDirectory() ? value : null
  } catch {
    return null
  }
}

/** Keep absent ZDOTDIR absent: assigning HOME would change the environment inherited by child processes. */
export function resolveInheritedZdotdir(env: EnvLike): string | null {
  return (
    usableInheritedZdotdir(env.ZDOTDIR) ?? usableInheritedZdotdir(env.ORCA_ORIG_ZDOTDIR) ?? null
  )
}

export function inheritedZdotdirEnv(inherited: string | null): Record<string, string> {
  return inherited ? { ORCA_ORIG_ZDOTDIR: inherited } : {}
}
