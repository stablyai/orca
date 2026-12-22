import path from 'node:path'
import { stripWindowsPathQuotes } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { readWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'

// Windows environment keys are case-insensitive even though this Record is not.
export function readEnvCaseInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const direct = env[key]
  if (direct !== undefined) {
    return direct
  }
  const lowerKey = key.toLowerCase()
  return Object.entries(env).find(([envKey]) => envKey.toLowerCase() === lowerKey)?.[1]
}

export const readDiscoveryPathEnv = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string =>
  readWindowsDiscoveryPath(env, platform) ?? readEnvCaseInsensitive(env, 'PATH') ?? ''

/** A bare command resolves relative, empty or driveless (`\tools`) PATH entries against the child's cwd. */
export function commandPathNeedsCwd(env: NodeJS.ProcessEnv, platform = process.platform): boolean {
  const isWin = platform === 'win32'
  const pathApi = isWin ? path.win32 : path.posix
  return readDiscoveryPathEnv(env, platform)
    .split(isWin ? ';' : ':')
    .map((dir) => (isWin ? stripWindowsPathQuotes(dir) : dir))
    .some((dir) => !pathApi.isAbsolute(dir) || (isWin && pathApi.parse(dir).root.length === 1))
}
