import { readdir, readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import {
  BASH_LOGIN_FILES,
  FISH_CONFIG_FILE,
  FISH_SNIPPET_DIR,
  FISH_SNIPPET_SUFFIX,
  ZSH_AFTER_ENV_FILES,
  ZSH_ENV_FILE,
  parseAssignedValues,
  startupVariables,
  zshDirFromEnvFile,
  type StartupFileSyntax
} from './shell-startup-env'

const VALID_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

async function readTextOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

export async function readShellStartupFileContents(
  home: string,
  shell: string | undefined,
  configHome: string | undefined
): Promise<{
  contents: (string | null)[]
  syntax: StartupFileSyntax
  collectEachFile: boolean
} | null> {
  const name = shell ? posix.basename(shell).toLowerCase() : 'zsh'
  if (name === 'zsh') {
    const zshEnvPath = posix.join(home, ZSH_ENV_FILE)
    const zshEnv = await readTextOrNull(zshEnvPath)
    const zshDir = zshDirFromEnvFile(zshEnv, home, configHome)
    const rest = await Promise.all(
      ZSH_AFTER_ENV_FILES.map((file) => readTextOrNull(posix.join(zshDir, file)))
    )
    return { contents: [zshEnv, ...rest], syntax: 'export', collectEachFile: false }
  }
  if (name === 'bash') {
    const contents = await Promise.all(
      BASH_LOGIN_FILES.map((file) => readTextOrNull(posix.join(home, file)))
    )
    // Bash login shells source the first existing file, while readShellStartupEnvVar scans all three
    // (and .bash_profile often sources .profile), so collect candidates from every login file.
    return { contents, syntax: 'export', collectEachFile: true }
  }
  if (name === 'fish') {
    const fishDir = posix.join(configHome?.trim() || posix.join(home, '.config'), 'fish')
    const snippetDir = posix.join(fishDir, FISH_SNIPPET_DIR)
    const snippets: string[] = await readdir(snippetDir)
      .then((entries) =>
        entries
          .filter((entry) => entry.endsWith(FISH_SNIPPET_SUFFIX))
          .sort()
          .map((entry) => posix.join(snippetDir, entry))
      )
      .catch(() => [])
    const contents = await Promise.all(
      [...snippets, posix.join(fishDir, FISH_CONFIG_FILE)].map(readTextOrNull)
    )
    return { contents, syntax: 'fish-set', collectEachFile: false }
  }
  return null
}

/** Async counterpart to readShellStartupEnvVar: reads active-shell startup files once for all names. */
export async function readShellStartupEnvVarsAsync<T extends string>(
  names: readonly T[],
  home: string | undefined,
  shell: string | undefined,
  configHome: string | undefined
): Promise<Partial<Record<T, string[]>>> {
  if (process.platform === 'win32' || !home) {
    return {}
  }
  const validNames = names.filter((name) => VALID_ENV_NAME.test(name))
  if (validNames.length === 0) {
    return {}
  }
  const loaded = await readShellStartupFileContents(home, shell, configHome)
  if (!loaded) {
    return {}
  }
  if (!validNames.some((name) => loaded.contents.some((content) => content?.includes(name)))) {
    return {}
  }
  const collected: Partial<Record<T, string[]>> = {}
  const nameSet = new Set<string>(validNames)
  const lastValues = new Map<string, string>()
  const recordLastValues = (): void => {
    for (const name of validNames) {
      const value = lastValues.get(name)
      if (value === undefined) {
        continue
      }
      const existing = collected[name]
      if (!existing) {
        collected[name] = [value]
      } else if (!existing.includes(value)) {
        existing.push(value)
      }
    }
  }
  const variables = startupVariables(home, configHome)
  for (const content of loaded.contents) {
    if (content === null) {
      continue
    }
    parseAssignedValues(content, nameSet, loaded.syntax, variables, lastValues)
    if (loaded.collectEachFile) {
      recordLastValues()
    }
  }
  if (!loaded.collectEachFile) {
    recordLastValues()
  }
  return collected
}
