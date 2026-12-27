import { homedir } from 'node:os'
import path from 'node:path'
import { hasPathSeparatorToken } from '#shared/agent-launch/installation/managed-agent-command-token'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'
import { refuseStepLaunch } from './agent-launch-refusal'
import { readExecutableFileIdentity } from '../agent-executable/local-agent-executable-resolution'

function envValue(
  env: NodeJS.ProcessEnv,
  key: string,
  platform: NodeJS.Platform
): string | undefined {
  if (env[key] !== undefined) {
    return env[key]
  }
  if (platform !== 'win32') {
    return undefined
  }
  const lower = key.toLowerCase()
  return Object.entries(env).find(([entry]) => entry.toLowerCase() === lower)?.[1]
}

function tokenExpandsHome(raw: string, platform: NodeJS.Platform): boolean {
  return raw.startsWith('~/') || (platform === 'win32' && raw.startsWith('~\\'))
}

export function expandHomeToken(
  token: string,
  raw: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string {
  if (!tokenExpandsHome(raw, platform) || !(token.startsWith('~/') || token.startsWith('~\\'))) {
    return token
  }
  const home =
    envValue(env, 'HOME', platform) ?? envValue(env, 'USERPROFILE', platform) ?? homedir()
  return path.join(home, token.slice(2))
}

function pathApiFor(platform: NodeJS.Platform): typeof path.posix {
  return platform === 'win32' ? path.win32 : path.posix
}

function isAbsolutePath(value: string, platform: NodeJS.Platform): boolean {
  return pathApiFor(platform).isAbsolute(value)
}

function resolveRelativePath(
  value: string,
  platform: NodeJS.Platform,
  cwd: string | undefined
): string {
  if (isAbsolutePath(value, platform)) {
    return pathApiFor(platform).normalize(value)
  }
  if (!cwd) {
    refuseStepLaunch('relative path requires a launch cwd')
  }
  return pathApiFor(platform).resolve(cwd, value)
}

export async function resolveExecutableToken(
  token: string,
  raw: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  cwd: string | undefined,
  shellEnv: NodeJS.ProcessEnv = env
): Promise<string> {
  const expanded = expandHomeToken(token, raw, shellEnv, platform)
  const candidate =
    hasPathSeparatorToken(expanded) && !isAbsolutePath(expanded, platform)
      ? resolveRelativePath(expanded, platform, cwd)
      : expanded
  const resolved = await resolveCommandOnLocalPath(candidate, {
    platform,
    env,
    cwd
  })
  if (!resolved || !isAbsolutePath(resolved, platform)) {
    refuseStepLaunch('could not resolve the executable in the spawn environment')
  }
  return resolved
}

export async function resolveScriptToken(
  token: string,
  raw: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  cwd: string | undefined,
  shellEnv: NodeJS.ProcessEnv = env
): Promise<string> {
  const expanded = expandHomeToken(token, raw, shellEnv, platform)
  const resolved = resolveRelativePath(expanded, platform, cwd)
  const identity = await readExecutableFileIdentity(resolved)
  if (!identity) {
    refuseStepLaunch('could not resolve the wrapper script')
  }
  return identity.canonicalPath
}
