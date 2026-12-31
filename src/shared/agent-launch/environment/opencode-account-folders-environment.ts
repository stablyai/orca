import { readEnvironmentVariable } from '../../shell/launch/environment-overlay'

export const OPENCODE_ACCOUNT_FOLDERS_ENV = 'ORCA_OPENCODE_ACCOUNT_FOLDERS'

/** What Orca's OpenCode plugin needs to put the user's values back; null means the user had none. */
export type OpenCodeAccountFolders = {
  configPath: string
  accountDataHome: string
  accountStateHome: string
  userDataHome: string | null
  userStateHome: string | null
  userDatabase: string | null
}

type Environment = Readonly<Record<string, string | undefined>>

function readAccountFolders(environment: Environment): OpenCodeAccountFolders | null {
  try {
    const folders = JSON.parse(environment[OPENCODE_ACCOUNT_FOLDERS_ENV] ?? 'null')
    return typeof folders?.configPath === 'string' ? folders : null
  } catch {
    return null
  }
}

/** The user's own `OPENCODE_CONFIG`, never the file Orca set for an added account. */
export function userOpenCodeConfigPath(
  environment: Environment,
  platform?: NodeJS.Platform
): string | undefined {
  const path = readEnvironmentVariable(environment, 'OPENCODE_CONFIG', platform)?.trim()
  return path && path !== readAccountFolders(environment)?.configPath ? path : undefined
}

/** Removes Orca's two values and returns what they held. */
export function removeOpenCodeAccountFolders(
  environment: Record<string, string | undefined>
): OpenCodeAccountFolders | null {
  const folders = readAccountFolders(environment)
  if (folders && environment.OPENCODE_CONFIG === folders.configPath) {
    delete environment.OPENCODE_CONFIG
  }
  delete environment[OPENCODE_ACCOUNT_FOLDERS_ENV]
  return folders
}
