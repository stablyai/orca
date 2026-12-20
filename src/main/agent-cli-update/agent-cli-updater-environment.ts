import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, posix, resolve, win32 } from 'node:path'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { normalizePathEntry } from '../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../shared/shell/launch/environment-overlay'
import {
  quoteCmdDoubleQuoted,
  quotePosixShellUnlessPlain
} from '../../shared/shell/launch/shell-argument-quoting'
import { resolvePathEnvKey } from '../pty/environment/windows-path-segment-merge'
import { windowsPathSegmentKey } from '../startup/shell-environment/windows-shell-path-ownership'
import { getSystem32Dir } from '../windows/windows-command-paths'
import type { OwnAgentCli } from './agent-cli-own-install'
import type { AgentCliUpdatePlan } from './agent-cli-update-agents'

// Codex takes a binary for a standalone install, which `codex update` reinstalls, only under this folder of `$CODEX_HOME`.
const CODEX_STANDALONE_RELEASES = /^(.*)\/packages\/standalone\/releases\//
const CODEX_STANDALONE_RELEASES_WINDOWS = /^(.*)[\\/]packages[\\/]standalone[\\/]releases[\\/]/i
const PLAIN_WIN_CMD_ARG = /^[a-zA-Z0-9_./@:\\-]+$/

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

function bunInstallOverrides(prefix: string, platform: NodeJS.Platform): Record<string, string> {
  const path = platform === 'win32' ? win32 : posix
  return {
    BUN_INSTALL: prefix,
    BUN_INSTALL_GLOBAL_DIR: path.join(prefix, 'install', 'global'),
    BUN_INSTALL_BIN: path.join(prefix, 'bin')
  }
}

/**
 * A CLI's updater picks the install to update, and the npm that owns it, from where PATH finds them.
 * When that is the user's own link or another Node, it refuses, waits on a prompt or installs a second copy.
 */
export async function agentCliUpdaterLaunch(
  agent: AgentCliUpdateAgent,
  cli: Pick<OwnAgentCli, 'command' | 'program' | 'realPath' | 'env' | 'packageManager'>,
  plan?: AgentCliUpdatePlan
): Promise<{ program: string; env: Record<string, string> }> {
  const env = await agentCliUpdaterEnvironment(agent, cli)
  const manager = cli.packageManager
  const program = manager?.link ?? cli.program
  const pathKey = resolvePathEnvKey(env, process.platform)
  const pathEnv =
    !manager || (manager.commandOnPath && manager.managerOnPath)
      ? env
      : {
          ...env,
          [pathKey]: [manager.folder ?? dirname(manager.link), env[pathKey]]
            .filter(Boolean)
            .join(delimiter)
        }
  if (!plan?.runnable || !plan.runner) {
    return { program, env: pathEnv }
  }
  const launchEnv =
    plan.runner === 'bun' && plan.prefix
      ? overlayEnvironmentVariables(
          pathEnv,
          bunInstallOverrides(plan.prefix, process.platform),
          process.platform
        )
      : pathEnv
  const runnerPath = await resolveCliCommandAsync(plan.runner, {
    pathEnv: launchEnv[pathKey] ?? null,
    installDirAllowed: () => false
  })
  if (!isAbsolute(runnerPath)) {
    throw new Error(`Could not find ${plan.runner} on PATH to update ${cli.command}.`)
  }
  return { program: runnerPath, env: launchEnv }
}

function quoteRunnerArg(arg: string): string {
  if (process.platform === 'win32') {
    return PLAIN_WIN_CMD_ARG.test(arg) ? arg : quoteCmdDoubleQuoted(arg)
  }
  return quotePosixShellUnlessPlain(arg)
}

/** The update as the user types it, led by the owning folder only where their PATH leads elsewhere. */
export function agentCliUpdateCommand(
  cli: Pick<OwnAgentCli, 'command' | 'packageManager'>,
  plan: AgentCliUpdatePlan
): string {
  const manager = cli.packageManager
  const managerFolder = manager && (manager.folder ?? dirname(manager.link))
  if (plan.runnable && plan.runner) {
    const command = [plan.runner, ...plan.args.map(quoteRunnerArg)].join(' ')
    const prefixes: string[] = []
    if (manager && !manager.managerOnPath && managerFolder) {
      prefixes.push(`PATH=${quotePosixShellUnlessPlain(managerFolder)}:"$PATH"`)
    }
    if (plan.runner === 'bun' && plan.prefix) {
      for (const [key, value] of Object.entries(
        bunInstallOverrides(plan.prefix, process.platform)
      )) {
        prefixes.push(`${key}=${quotePosixShellUnlessPlain(value)}`)
      }
    }
    return prefixes.length > 0 ? `${prefixes.join(' ')} ${command}` : command
  }
  if (!manager || !managerFolder) {
    return plan.runnable ? [cli.command, ...plan.args].join(' ') : plan.command
  }
  const command = plan.runnable
    ? [quotePosixShellUnlessPlain(basename(manager.link)), ...plan.args].join(' ')
    : manager.kind === 'bun'
      ? plan.command.replace(/^npm install -g /, 'bun add -g ')
      : plan.command
  const found = plan.runnable
    ? manager.commandOnPath && manager.managerOnPath
    : manager.managerOnPath || !command.startsWith(`${manager.kind} `)
  return found ? command : `PATH=${quotePosixShellUnlessPlain(managerFolder)}:"$PATH" ${command}`
}
