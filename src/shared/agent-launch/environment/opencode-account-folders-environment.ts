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

function orcaConfigPath(environment: Environment): string | undefined {
  try {
    return JSON.parse(environment[OPENCODE_ACCOUNT_FOLDERS_ENV] ?? 'null')?.configPath
  } catch {
    return undefined
  }
}

/** The user's own `OPENCODE_CONFIG`, never the file Orca set for an added account. */
export function userOpenCodeConfigPath(
  environment: Environment,
  platform?: NodeJS.Platform
): string | undefined {
  const path = readEnvironmentVariable(environment, 'OPENCODE_CONFIG', platform)?.trim()
  return path && path !== orcaConfigPath(environment) ? path : undefined
}

export function removeOpenCodeAccountFolders(
  environment: Record<string, string | undefined>
): void {
  const configPath = orcaConfigPath(environment)
  if (configPath && environment.OPENCODE_CONFIG === configPath) {
    delete environment.OPENCODE_CONFIG
  }
  delete environment[OPENCODE_ACCOUNT_FOLDERS_ENV]
}
