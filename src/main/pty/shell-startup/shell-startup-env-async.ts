import { readdir, readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import {
  BASH_LOGIN_FILES,
  FISH_CONFIG_FILE,
  FISH_SNIPPET_DIR,
  FISH_SNIPPET_SUFFIX,
  ZSH_AFTER_ENV_FILES,
  ZSH_ENV_FILE,
  parseAssignedValue,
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

async function readShellStartupFileContents(
  home: string,
  shell: string | undefined,
  configHome: string | undefined,
  collectCandidates: boolean
): Promise<{
  contents: (string | null)[]
  syntax: StartupFileSyntax
} | null> {
  const name = shell ? posix.basename(shell).toLowerCase() : 'zsh'
  if (name === 'zsh') {
    const zshEnvPath = posix.join(home, ZSH_ENV_FILE)
    const zshEnv = await readTextOrNull(zshEnvPath)
    const zshDir = zshEnv
      ? (parseAssignedValue(zshEnv, 'ZDOTDIR', home, 'parameter') ?? home)
      : home
    const rest = await Promise.all(
      ZSH_AFTER_ENV_FILES.map((file) => readTextOrNull(posix.join(zshDir, file)))
    )
    return { contents: [zshEnv, ...rest], syntax: 'export' }
  }
  if (name === 'bash') {
    const contents = await Promise.all(
      BASH_LOGIN_FILES.map((file) => readTextOrNull(posix.join(home, file)))
    )
    return {
      contents: collectCandidates
        ? contents
        : [contents.find((content) => content !== null) ?? null],
      syntax: 'export'
    }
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
    return { contents, syntax: 'fish-set' }
  }
  return null
}

/** Async counterpart to readShellStartupEnvVar: reads active-shell startup files once for all names. */
export async function readShellStartupEnvVarsAsync<T extends string>(
  names: readonly T[],
  home: string | undefined,
  shell: string | undefined,
  configHome: string | undefined,
  { collectCandidates = false }: { collectCandidates?: boolean } = {}
): Promise<Partial<Record<T, string[]>>> {
  if (process.platform === 'win32' || !home) {
    return {}
  }
  const validNames = names.filter((name) => VALID_ENV_NAME.test(name))
  if (validNames.length === 0) {
    return {}
  }
  const loaded = await readShellStartupFileContents(home, shell, configHome, collectCandidates)
  if (!loaded) {
    return {}
  }
  const lastByName: Partial<Record<T, string | null>> = {}
  const collected: Partial<Record<T, string[]>> = {}
  const record = (name: T, value: string): void => {
    const existing = collected[name]
    if (!existing) {
      collected[name] = [value]
    } else if (!existing.includes(value)) {
      existing.push(value)
    }
  }
  for (const content of loaded.contents) {
    if (content === null) {
      continue
    }
    for (const name of validNames) {
      lastByName[name] = parseAssignedValue(content, name, home, loaded.syntax, lastByName[name])
      if (collectCandidates && lastByName[name] !== undefined) {
        record(name, lastByName[name] ?? '')
      }
    }
  }
  for (const name of validNames) {
    const finalValue = lastByName[name]
    if (finalValue !== undefined) {
      record(name, finalValue ?? '')
    }
  }
  return collected
}
