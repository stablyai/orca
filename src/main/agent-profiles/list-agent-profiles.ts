import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import {
  codexProfileNameFromFileName,
  isAgentProfileName,
  type AgentProfileAgent
} from '../../shared/agent-launch/profiles/agent-profiles'
import { hermesProfileIsLive } from '../../shared/hermes/hermes-active-profile-home'

export type ListAgentProfilesOptions = {
  env?: NodeJS.ProcessEnv
  homeDir?: string
  platform?: NodeJS.Platform
  /** The Codex home the launch uses; absent falls back to CODEX_HOME or ~/.codex. */
  codexHome?: string
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (entry) => entry.isDirectory(),
    () => false
  )
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then(
    (entry) => entry.isFile(),
    () => false
  )
}

async function defaultHermesHome(
  env: NodeJS.ProcessEnv,
  homeDir: string,
  platform: NodeJS.Platform
): Promise<string> {
  const dotfolder = join(homeDir, '.hermes')
  if (platform !== 'win32') {
    return dotfolder
  }
  const localAppData = env.LOCALAPPDATA?.trim()
  if (
    !localAppData ||
    localAppData.length > 32_768 ||
    localAppData.includes('\0') ||
    !isAbsolute(localAppData)
  ) {
    return dotfolder
  }
  const localAppDataHome = join(resolve(localAppData), 'hermes')
  const [localExists, dotExists] = await Promise.all([
    isDirectory(localAppDataHome),
    isDirectory(dotfolder)
  ])
  return !localExists && dotExists ? dotfolder : localAppDataHome
}

async function listHermesProfiles(home: string): Promise<string[]> {
  const profilesDir = join(home, 'profiles')
  const entries = await readdir(profilesDir, { withFileTypes: true }).catch(() => [])
  const names = entries
    .filter(
      (entry) =>
        (entry.isDirectory() || entry.isSymbolicLink()) &&
        entry.name !== 'default' &&
        isAgentProfileName('hermes', entry.name)
    )
    .map((entry) => entry.name)
  const live = await Promise.all(
    names.map((name) =>
      hermesProfileIsLive(join(profilesDir, name)).then((isLive) => (isLive ? name : null))
    )
  )
  return live.filter((name): name is string => name !== null).sort()
}

async function listOmpProfiles(homeDir: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const profilesDir = join(homeDir, env.PI_CONFIG_DIR || '.omp', 'profiles')
  const entries = await readdir(profilesDir, { withFileTypes: true }).catch(() => [])
  const checks = await Promise.all(
    entries
      .filter(
        (entry) =>
          (entry.isDirectory() || entry.isSymbolicLink()) &&
          entry.name !== 'default' &&
          isAgentProfileName('omp', entry.name)
      )
      .map((entry) =>
        isDirectory(join(profilesDir, entry.name)).then((dir) => (dir ? entry.name : null))
      )
  )
  return checks.filter((name): name is string => name !== null).sort()
}

async function listCodexProfiles(homes: readonly string[]): Promise<string[]> {
  const profiles = new Set<string>()
  for (const home of homes) {
    const entries = await readdir(home, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const name = codexProfileNameFromFileName(entry.name)
      if (name && (await isFile(join(home, entry.name)))) {
        profiles.add(name)
      }
    }
  }
  return [...profiles].sort()
}

/** Named config profiles this host's launch for `agent` can select. */
export async function listAgentProfiles(
  agent: AgentProfileAgent,
  options: ListAgentProfilesOptions = {}
): Promise<string[]> {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? homedir()
  switch (agent) {
    case 'hermes': {
      const explicit = env.HERMES_HOME?.trim()
      const home =
        explicit || (await defaultHermesHome(env, homeDir, options.platform ?? process.platform))
      return listHermesProfiles(home)
    }
    case 'omp':
      return listOmpProfiles(homeDir, env)
    case 'codex': {
      const home = options.codexHome?.trim() || env.CODEX_HOME?.trim() || join(homeDir, '.codex')
      return listCodexProfiles([home])
    }
  }
}
