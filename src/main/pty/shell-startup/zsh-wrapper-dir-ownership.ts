/** Accept real startup-file directories; reject Orca wrappers by their marker or legacy path shape. */
import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { ZSH_WRAPPER_DIR_MARKER_FILE } from './shell-templates'

type EnvLike = Record<string, string | undefined>

const ZSH_STARTUP_FILES = ['.zshenv', '.zshrc', '.zprofile', '.zlogin'] as const

function hasLegacyZshWrapperDirShape(normalizedDir: string): boolean {
  return normalizedDir.endsWith('/shell-ready/zsh')
}

export function isOrcaOwnedZshWrapperDir(dir: string): boolean {
  const normalized = dir.replace(/\/+$/, '')
  if (!normalized) {
    return false
  }
  return (
    existsSync(`${normalized}/${ZSH_WRAPPER_DIR_MARKER_FILE}`) ||
    hasLegacyZshWrapperDirShape(normalized)
  )
}

function usableInheritedZdotdir(value: string | undefined): string | null {
  if (!value) {
    return null
  }
  const normalized = value.replace(/\/+$/, '')
  if (!normalized || isOrcaOwnedZshWrapperDir(normalized)) {
    return null
  }
  if (!ZSH_STARTUP_FILES.some((file) => existsSync(`${normalized}/${file}`))) {
    return null
  }
  return value
}

/** Keep absent ZDOTDIR absent: assigning HOME would change the environment inherited by child processes. */
export function resolveInheritedZdotdir(env: EnvLike): string | null {
  return (
    usableInheritedZdotdir(env.ZDOTDIR) ?? usableInheritedZdotdir(env.ORCA_ORIG_ZDOTDIR) ?? null
  )
}

function pathExistsAsync(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

async function usableInheritedZdotdirAsync(value: string | undefined): Promise<string | null> {
  const normalized = value?.replace(/\/+$/, '')
  if (!value || !normalized || hasLegacyZshWrapperDirShape(normalized)) {
    return null
  }
  const [isOrcaWrapper, ...startupFiles] = await Promise.all(
    [ZSH_WRAPPER_DIR_MARKER_FILE, ...ZSH_STARTUP_FILES].map((file) =>
      pathExistsAsync(`${normalized}/${file}`)
    )
  )
  return !isOrcaWrapper && startupFiles.some(Boolean) ? value : null
}

/** resolveInheritedZdotdir without sync fs, for spawns planned on the main thread. */
export async function resolveInheritedZdotdirAsync(env: EnvLike): Promise<string | null> {
  return (
    (await usableInheritedZdotdirAsync(env.ZDOTDIR)) ??
    (await usableInheritedZdotdirAsync(env.ORCA_ORIG_ZDOTDIR))
  )
}

export function inheritedZdotdirEnv(inherited: string | null): Record<string, string> {
  return inherited ? { ORCA_ORIG_ZDOTDIR: inherited } : {}
}
