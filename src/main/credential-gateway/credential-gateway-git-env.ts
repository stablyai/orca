import { mkdtemp } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'

let gitHome: Promise<string> | null = null

/** No user's HOME: their git config, hooks and credential helpers never touch coordinator pushes. */
function privateGitHome(): Promise<string> {
  gitHome ??= mkdtemp(join(tmpdir(), 'orca-gateway-git-home-'))
  return gitHome
}

/** What git needs from this process beyond PATH; Windows' TLS and process start need these. */
function passedThroughEnv(): Record<string, string> {
  if (process.platform !== 'win32') {
    return {}
  }
  const kept: Record<string, string> = {}
  for (const name of ['SystemRoot', 'ComSpec', 'PATHEXT']) {
    const value = process.env[name]
    if (value !== undefined) {
      kept[name] = value
    }
  }
  return kept
}

/** The coordinator's git for gateway pushes: no prompts, no system, global or user config. */
export async function isolatedGitEnv(): Promise<Record<string, string>> {
  const home = await privateGitHome()
  return {
    ...passedThroughEnv(),
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    USERPROFILE: home,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull
  }
}
