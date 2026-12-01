import { readdir, readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { _shellStartupEnvInternals, type ShellStartupEnvSource } from './shell-startup-env'

type StartupFileSnapshot = {
  contents: readonly string[]
  syntax: 'export' | 'fish-set'
}

const inFlightSnapshots = new Map<string, Promise<StartupFileSnapshot>>()

async function fishSnippetPathsAsync(snippetDir: string): Promise<string[]> {
  try {
    const entries = await readdir(snippetDir)
    return entries
      .filter((entry) => entry.endsWith(_shellStartupEnvInternals.FISH_SNIPPET_SUFFIX))
      .sort()
      .map((entry) => posix.join(snippetDir, entry))
  } catch {
    return []
  }
}

async function zshStartupFilePathsAsync(
  home: string
): Promise<{ paths: readonly string[]; zshEnvContent: string | null }> {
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
  return {
    paths: [
      zshEnvPath,
      ..._shellStartupEnvInternals.ZSH_AFTER_ENV_FILES.map((file) => posix.join(zshDir, file))
    ],
    zshEnvContent: zshEnv
  }
}

async function loadStartupFilesSnapshotAsync(
  home: string,
  shell: string | undefined,
  configHome: string | undefined
): Promise<StartupFileSnapshot> {
  const name = shell ? posix.basename(shell).toLowerCase() : 'zsh'
  let paths: readonly string[] = []
  let syntax: 'export' | 'fish-set' = 'export'
  let preloadedFirst: string | null | undefined

  if (name === 'zsh') {
    const zsh = await zshStartupFilePathsAsync(home)
    paths = zsh.paths
    preloadedFirst = zsh.zshEnvContent
  } else if (name === 'bash') {
    paths = _shellStartupEnvInternals.BASH_LOGIN_FILES.map((file) => posix.join(home, file))
  } else if (name === 'fish') {
    syntax = 'fish-set'
    const fishDir = posix.join(configHome?.trim() || posix.join(home, '.config'), 'fish')
    paths = [
      ...(await fishSnippetPathsAsync(
        posix.join(fishDir, _shellStartupEnvInternals.FISH_SNIPPET_DIR)
      )),
      posix.join(fishDir, _shellStartupEnvInternals.FISH_CONFIG_FILE)
    ]
  }

  const contents: string[] = []
  for (const [index, filePath] of paths.entries()) {
    if (index === 0 && preloadedFirst !== undefined) {
      if (preloadedFirst !== null) {
        contents.push(preloadedFirst)
      }
      continue
    }
    try {
      contents.push(await readFile(filePath, 'utf8'))
    } catch {
      // Missing or unreadable startup files are skipped.
    }
  }
  return { contents, syntax }
}

function readStartupFilesSnapshotAsync(
  home: string,
  shell: string | undefined,
  configHome: string | undefined
): Promise<StartupFileSnapshot> {
  const key = `${home}\0${shell ?? ''}\0${configHome ?? ''}`
  const existing = inFlightSnapshots.get(key)
  if (existing) {
    return existing
  }
  const load = loadStartupFilesSnapshotAsync(home, shell, configHome).finally(() => {
    if (inFlightSnapshots.get(key) === load) {
      inFlightSnapshots.delete(key)
    }
  })
  inFlightSnapshots.set(key, load)
  return load
}

function setCachedStartupEnvVar(cacheKey: string, value: string | undefined): void {
  const { cache, SHELL_STARTUP_ENV_CACHE_MAX_ENTRIES } = _shellStartupEnvInternals
  cache.delete(cacheKey)
  cache.set(cacheKey, value)
  while (cache.size > SHELL_STARTUP_ENV_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next()
    if (oldest.done) {
      break
    }
    cache.delete(oldest.value)
  }
}

/** Warm multiple startup env vars from one shared async file read so sync readers hit memory. */
export async function warmSessionShellStartupEnvVarsAsync(
  names: readonly string[],
  sessionEnv: ShellStartupEnvSource | undefined,
  shellOverride?: string
): Promise<void> {
  if (process.platform === 'win32') {
    return
  }
  const home = sessionEnv?.HOME ?? process.env.HOME
  if (!home) {
    return
  }
  const shell = shellOverride ?? sessionEnv?.SHELL ?? process.env.SHELL
  const configHome = sessionEnv?.XDG_CONFIG_HOME ?? process.env.XDG_CONFIG_HOME
  const { cache } = _shellStartupEnvInternals

  const missing: { name: string; cacheKey: string }[] = []
  for (const name of names) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      continue
    }
    const cacheKey = `${name}\0${home}\0${shell ?? ''}\0${configHome ?? ''}`
    if (cache.has(cacheKey)) {
      const cached = cache.get(cacheKey)
      cache.delete(cacheKey)
      cache.set(cacheKey, cached)
    } else {
      missing.push({ name, cacheKey })
    }
  }
  if (missing.length === 0) {
    return
  }

  const snapshot = await readStartupFilesSnapshotAsync(home, shell, configHome)
  for (const { name, cacheKey } of missing) {
    if (cache.has(cacheKey)) {
      continue
    }
    let lastMatch: string | undefined
    for (const content of snapshot.contents) {
      const match = _shellStartupEnvInternals.parseAssignedValue(
        content,
        name,
        home,
        snapshot.syntax
      )
      if (match !== undefined) {
        lastMatch = match
      }
    }
    setCachedStartupEnvVar(cacheKey, lastMatch)
  }
}
