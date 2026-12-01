import { readdir, readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { _shellStartupEnvInternals, type ShellStartupEnvSource } from './shell-startup-env'

async function fishSnippetPathsAsync(snippetDir: string): Promise<readonly string[]> {
  try {
    return (await readdir(snippetDir))
      .filter((entry) => entry.endsWith(_shellStartupEnvInternals.FISH_SNIPPET_SUFFIX))
      .sort()
      .map((entry) => posix.join(snippetDir, entry))
  } catch {
    return []
  }
}

async function zshStartupFilePathsAsync(home: string): Promise<readonly string[]> {
  const zshEnvPath = posix.join(home, _shellStartupEnvInternals.ZSH_ENV_FILE)
  let zshEnv: string | null = null
  try {
    zshEnv = await readFile(zshEnvPath, 'utf8')
  } catch {
    zshEnv = null
  }
  const zshDir = zshEnv
    ? (_shellStartupEnvInternals.parseAssignedValue(zshEnv, 'ZDOTDIR', home, 'export') ?? home)
    : home
  return [
    zshEnvPath,
    ..._shellStartupEnvInternals.ZSH_AFTER_ENV_FILES.map((file) => posix.join(zshDir, file))
  ]
}

async function shellStartupFilesAsync(
  home: string,
  shell: string | undefined,
  configHome: string | undefined
): Promise<{ paths: readonly string[]; syntax: 'export' | 'fish-set' }> {
  if (!shell) {
    return { paths: await zshStartupFilePathsAsync(home), syntax: 'export' }
  }
  const name = posix.basename(shell).toLowerCase()
  if (name === 'zsh') {
    return { paths: await zshStartupFilePathsAsync(home), syntax: 'export' }
  }
  if (name === 'bash') {
    return {
      paths: _shellStartupEnvInternals.BASH_LOGIN_FILES.map((file) => posix.join(home, file)),
      syntax: 'export'
    }
  }
  if (name === 'fish') {
    const fishDir = posix.join(configHome?.trim() || posix.join(home, '.config'), 'fish')
    return {
      paths: [
        ...(await fishSnippetPathsAsync(
          posix.join(fishDir, _shellStartupEnvInternals.FISH_SNIPPET_DIR)
        )),
        posix.join(fishDir, _shellStartupEnvInternals.FISH_CONFIG_FILE)
      ],
      syntax: 'fish-set'
    }
  }
  return { paths: [], syntax: 'export' }
}

const inFlightReads = new Map<string, Promise<string | undefined>>()

async function readStartupFilesEnvVarAsync(
  name: string,
  home: string | undefined,
  shell: string | undefined,
  configHome: string | undefined
): Promise<string | undefined> {
  if (!home || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    return undefined
  }
  const { cache, parseAssignedValue, SHELL_STARTUP_ENV_CACHE_MAX_ENTRIES } =
    _shellStartupEnvInternals
  const cacheKey = `${name}\0${home}\0${shell ?? ''}\0${configHome ?? ''}`
  const cached = cache.get(cacheKey)
  if (cache.has(cacheKey)) {
    cache.delete(cacheKey)
    cache.set(cacheKey, cached)
    return cached
  }
  const existing = inFlightReads.get(cacheKey)
  if (existing) {
    return existing
  }
  const readPromise = (async () => {
    let lastMatch: string | undefined
    const { paths, syntax } = await shellStartupFilesAsync(home, shell, configHome)
    for (const path of paths) {
      let content: string
      try {
        content = await readFile(path, 'utf8')
      } catch {
        continue
      }
      const match = parseAssignedValue(content, name, home, syntax)
      if (match !== undefined) {
        lastMatch = match
      }
    }
    cache.set(cacheKey, lastMatch)
    while (cache.size > SHELL_STARTUP_ENV_CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next()
      if (oldest.done) {
        break
      }
      cache.delete(oldest.value)
    }
    return lastMatch
  })().finally(() => {
    if (inFlightReads.get(cacheKey) === readPromise) {
      inFlightReads.delete(cacheKey)
    }
  })
  inFlightReads.set(cacheKey, readPromise)
  return readPromise
}

export async function readShellStartupEnvVarAsync(
  name: string,
  home = process.env.HOME,
  shell = process.env.SHELL,
  configHome = process.env.XDG_CONFIG_HOME
): Promise<string | undefined> {
  return process.platform === 'win32'
    ? undefined
    : readStartupFilesEnvVarAsync(name, home, shell, configHome)
}

export function readSessionShellStartupEnvVarAsync(
  name: string,
  sessionEnv: ShellStartupEnvSource | undefined,
  shellOverride?: string
): Promise<string | undefined> {
  return readShellStartupEnvVarAsync(
    name,
    sessionEnv?.HOME ?? process.env.HOME,
    shellOverride ?? sessionEnv?.SHELL ?? process.env.SHELL,
    sessionEnv?.XDG_CONFIG_HOME ?? process.env.XDG_CONFIG_HOME
  )
}
