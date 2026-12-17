import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, resolve, win32 } from 'node:path'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { normalizePathEntry } from '../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../shared/shell/launch/environment-overlay'
import { resolvePathEnvKey } from '../pty/environment/windows-path-segment-merge'
import { windowsPathSegmentKey } from '../startup/shell-environment/windows-shell-path-ownership'
import { getSystem32Dir } from '../windows/windows-command-paths'

// Codex takes a binary for a standalone install, which `codex update` reinstalls, only under this folder of `$CODEX_HOME`.
const CODEX_STANDALONE_RELEASES = /^(.*)\/packages\/standalone\/releases\//
const CODEX_STANDALONE_RELEASES_WINDOWS = /^(.*)[\\/]packages[\\/]standalone[\\/]releases[\\/]/i

/** The home a standalone Codex at `realPath` was installed into, unless its updater already sees that one. */
async function codexUpdaterHome(
  env: Record<string, string>,
  realPath: string,
  platform: NodeJS.Platform
): Promise<string | null> {
  const windows = platform === 'win32'
  const path = windows ? win32 : posix
  const prefix = (windows ? CODEX_STANDALONE_RELEASES_WINDOWS : CODEX_STANDALONE_RELEASES).exec(
    realPath
  )?.[1]
  if (prefix === undefined) {
    return null
  }
  const home = path.resolve(`${prefix}${path.sep}`)
  const userHome = windows ? readEnvironmentVariable(env, 'USERPROFILE', platform) : env.HOME
  const seen =
    readEnvironmentVariable(env, 'CODEX_HOME', platform) ||
    path.join(userHome || homedir(), '.codex')
  // A home that resolves to it keeps its spelling, which the installer writes into the links it makes.
  const resolved = await realpath(resolve(homedir(), seen)).catch(() => null)
  const same = windows ? resolved?.toLowerCase() === home.toLowerCase() : resolved === home
  return same ? null : home
}

/**
 * Codex's updater sees the home its binary is in; a chat's can be another (#16512).
 *
 * On Windows, System32 also comes first on its PATH. Its install.ps1 calls `tar` with drive paths;
 * Git for Windows' GNU tar, often earlier on PATH, reads `C:\...` as a remote host and the update
 * fails. Other updaters keep their PATH: System32's bash.exe would shadow Git's bash.
 */
export async function agentCliUpdaterEnvironment(
  agent: AgentCliUpdateAgent,
  cli: { env: Record<string, string>; realPath: string },
  platform: NodeJS.Platform = process.platform
): Promise<Record<string, string>> {
  if (agent !== 'codex') {
    return cli.env
  }
  const home = await codexUpdaterHome(cli.env, cli.realPath, platform)
  const env = home ? overlayEnvironmentVariables(cli.env, { CODEX_HOME: home }, platform) : cli.env
  if (platform !== 'win32') {
    return env
  }
  const key = resolvePathEnvKey(env, platform)
  const system32 = getSystem32Dir(env)
  const system32Key = windowsPathSegmentKey(system32)
  const rest = (env[key] ?? '').split(';').filter((dir) => {
    const entry = normalizePathEntry('win32', dir)
    return entry !== '' && windowsPathSegmentKey(entry) !== system32Key
  })
  return { ...env, [key]: [system32, ...rest].join(';') }
}
