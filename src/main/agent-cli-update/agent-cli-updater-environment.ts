import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, posix, resolve, win32 } from 'node:path'
import type { AgentCliUpdateAgent } from '#shared/agent-launch/installation/agent-cli-update'
import { resolveCliCommandAsync } from '#shared/shell/command-resolution/node-cli-command-async-resolution'
import { normalizePathEntry } from '#shared/shell/command-resolution/node-cli-command-resolution'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '#shared/shell/launch/environment-overlay'
import {
  quoteCmdDoubleQuoted,
  quotePosixShellUnlessPlain
} from '#shared/shell/launch/shell-argument-quoting'
import { resolvePathEnvKey } from '../pty/environment/windows-path-segment-merge'
import { windowsPathSegmentKey } from '../shell-environment/windows-shell-path-ownership'
import { getSystem32Dir } from '../windows/windows-command-paths'
import type { OwnAgentCli } from './agent-cli-own-install'
import type { AgentCliUpdatePlan } from './agent-cli-update-agents'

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

/**
 * A CLI's updater picks the install to update, and the npm that owns it, from where PATH finds them.
 * When that is the user's own link or another Node, it refuses, waits on a prompt or installs a second copy.
 */
export async function agentCliUpdaterLaunch(
  agent: AgentCliUpdateAgent,
  cli: Pick<OwnAgentCli, 'program' | 'realPath' | 'env' | 'packageManager'>
): Promise<{ program: string; env: Record<string, string> }> {
  const env = await agentCliUpdaterEnvironment(agent, cli)
  const manager = cli.packageManager
  const program = manager?.link ?? cli.program
  if (!manager || (manager.commandOnPath && manager.managerOnPath)) {
    return { program, env }
  }
  const key = resolvePathEnvKey(env, process.platform)
  return {
    program,
    env: { ...env, [key]: [dirname(program), env[key]].filter(Boolean).join(delimiter) }
  }
}

/** The update as the user types it, led by the owning folder only where their PATH leads elsewhere. */
export function agentCliUpdateCommand(
  cli: Pick<OwnAgentCli, 'command' | 'packageManager' | 'windowsNpmPrefix'>,
  plan: AgentCliUpdatePlan
): string {
  const manager = cli.packageManager
  if (!manager) {
    if (plan.runnable) {
      return [plan.program ?? cli.command, ...plan.args].join(' ')
    }
    const { windowsNpmPrefix: prefix } = cli
    return prefix
      ? plan.command.replace(
          /^npm install -g /,
          (install) => `${install}--prefix ${quoteCmdDoubleQuoted(prefix)} `
        )
      : plan.command
  }
  const command = plan.runnable
    ? [quotePosixShellUnlessPlain(basename(manager.link)), ...plan.args].join(' ')
    : manager.kind === 'bun'
      ? plan.command.replace(/^npm install -g /, 'bun add -g ')
      : plan.command
  const found = plan.runnable
    ? manager.commandOnPath && manager.managerOnPath
    : manager.managerOnPath || !command.startsWith(`${manager.kind} `)
  return found
    ? command
    : `PATH=${quotePosixShellUnlessPlain(dirname(manager.link))}:"$PATH" ${command}`
}

const RESOLVE_UPDATER_PROGRAM_TIMEOUT_MS = 10_000

/** Where the package manager that owns a CLI is installed, found as the CLI itself was. */
export async function resolveUpdaterProgram(
  command: string,
  env: Record<string, string>,
  timeoutMs: number = RESOLVE_UPDATER_PROGRAM_TIMEOUT_MS
): Promise<string> {
  // An absolute program names its own location; only a bare name is looked up on PATH.
  if (isAbsolute(command)) {
    return command
  }
  const homePath = env.HOME ?? env.USERPROFILE
  const lookup = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  // Reject even if a mounted PATH directory hangs so the caller's finally releases the installer permit.
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      lookup.abort()
      reject(new Error(`Timed out locating ${command} on PATH`))
    }, timeoutMs)
    timer.unref?.()
  })
  try {
    const resolved = await Promise.race([
      resolveCliCommandAsync(command, {
        signal: lookup.signal,
        pathEnv: env.PATH ?? env.Path ?? null,
        ...(homePath ? { homePath } : {})
      }),
      deadline
    ])
    if (!isAbsolute(resolved)) {
      throw new Error(`Could not locate ${command} on PATH`)
    }
    return resolved
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}
