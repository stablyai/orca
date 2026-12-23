// What the terminal adapters share: the launch they shape servers for, how a CLI's config names the
// relay token, the per-launch config file, and the checks a CLI must pass before its route is used.
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import type { BotToolServer } from '../../../shared/bot-tools'
import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import {
  findAgentExecutableIndex,
  isAgentExecutableToken,
  withArgsAfterAgentExecutable,
  withArgsBeforeAgentTerminator,
  type UnwrappedAgentCommandSlice
} from '../../../shared/agent-launch/startup/agent-executable-args'
import {
  quoteStartupArg,
  type AgentStartupShell
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { withClaudeResumeFolderEnv } from '../../../shared/agent-launch/startup/claude-resume-folder'
import {
  buildConfiguredProxyEnv,
  type NetworkProxySettings
} from '../../../shared/network/network-proxy'
import { MCP_TOKEN_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import { type SessionMcpTools, withSessionMcpToolsEnv } from '../session-mcp-tools'
import { cmdShimmedCommand } from '../../bots/bot-tools-claude'
import {
  CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
  CLAUDE_MCP_CONFIG_FLAG,
  claudeCliFlagSupport
} from '../../claude/cli-capabilities/claude-cli-flag-support'
import { isClaudeSideloadingRefused } from '../../claude/configuration/claude-sideload-policy'
import { resolveCommandOnLocalPath } from '../../ipc/command-path/command-path-resolver'
import { RELAY_AUTHORIZATION } from './codex-terminal-mcp-args'
import {
  terminalMcpCliSupports,
  terminalMcpCliSupportsInWsl,
  type TerminalMcpCliRequirement
} from './terminal-mcp-cli-support'
import { writeTerminalMcpLaunchFile, wslGuestDrivePath } from './terminal-mcp-launch-files'
import { resolveWslDistroName } from './terminal-mcp-wsl-servers'

/** One terminal launch, with the servers it gets already shaped for a terminal. */
export type TerminalMcpLaunch = {
  /** Relayed ones carry `RELAY_AUTHORIZATION`; command servers with saved env run through `orca mcp exec`. */
  servers: readonly BotToolServer[]
  /** The relay token, when one of `servers` goes through the relay. */
  token: string | null
  command: string
  shell: AgentStartupShell
  /** The spawn's env so far, read only. */
  env: Readonly<Record<string, string>>
  /** What the spawn drops from the env its provider adds (this process's own). */
  envToDelete?: readonly string[]
  cwd: string | undefined
  /** Set when the agent runs in a WSL distro (null: the default one). */
  wsl?: {
    distro: string | null
    /** Its servers that run the guest's `orca`, which reaches Windows over interop. */
    interop?: ReadonlySet<string>
  }
}

/** How one agent's CLI takes servers for one run. */
export type TerminalMcpAdapter = {
  /** The agent the host list's switches name. */
  agent: string
  /** The CLI's executable names, for the launch command's agent token. */
  executables: readonly string[]
  /** Set when `executables` name a launcher whose subcommand runs the CLI: its args go after the
   *  subcommand, and the CLI it runs is the one checked. */
  launcher?: { subcommand: string; runs: string }
  /** It delivers to a WSL distro too (with the servers WSL gets). */
  wsl: boolean
  deliver(launch: TerminalMcpLaunch, executable: string): Promise<TerminalMcpDelivery>
}

export type TerminalMcpDelivery =
  | {
      delivered: true
      command?: string
      /** Set in the spawn's env. */
      env?: Record<string, string>
      /** The CLI reads the token from `ORCA_MCP_TOKEN` in its env. */
      tokenInEnv: boolean
      /** Basename of the per-launch JSON file written under `mcp-terminal-launch`, if any. */
      launchFile?: string
      /** Server names a same-named entry of the agent's own or inline config shadows. */
      skipped?: readonly string[]
      /** Why some of its servers didn't make it, for every launch of this CLI (too old for them). */
      problem?: string
    }
  | {
      delivered: false
      reason: string
      /** True when it holds for every launch of this CLI (too old, refused), not just this one. */
      agentWide: boolean
    }

export const skip = (reason: string, agentWide = false): TerminalMcpDelivery => ({
  delivered: false,
  reason,
  agentWide
})

export const platformOf = (launch: TerminalMcpLaunch): NodeJS.Platform =>
  launch.wsl ? 'linux' : process.platform

/** The server with the relay token written in, for a CLI that reads its config verbatim. */
export function withLiteralToken(server: BotToolServer, token: string | null): BotToolServer {
  if (!('url' in server) || !server.headers || !token) {
    return server
  }
  return {
    ...server,
    headers: Object.fromEntries(
      Object.entries(server.headers).map(([name, value]) => [
        name,
        value === RELAY_AUTHORIZATION ? `Bearer ${token}` : value
      ])
    )
  }
}

/** The relay header in a CLI's own variable syntax. */
export function withTokenReference(server: BotToolServer, reference: string): BotToolServer {
  if (!('url' in server) || !server.headers) {
    return server
  }
  return {
    ...server,
    headers: Object.fromEntries(
      Object.entries(server.headers).map(([name, value]) => [
        name,
        value === RELAY_AUTHORIZATION ? `Bearer ${reference}` : value
      ])
    )
  }
}

export function shimmed(server: BotToolServer, platform: NodeJS.Platform): BotToolServer {
  return 'url' in server ? server : { ...server, ...cmdShimmedCommand(server, platform) }
}

/** A launch file's path as the agent opens it: its guest path in WSL. */
export async function launchFilePath(
  launch: TerminalMcpLaunch,
  agent: string,
  config: unknown
): Promise<string | null> {
  return launchTextFilePath(launch, agent, 'json', `${JSON.stringify(config, null, 2)}\n`)
}

/** `launchFilePath` for a file of any kind (a Pi extension's source). */
export async function launchTextFilePath(
  launch: TerminalMcpLaunch,
  agent: string,
  extension: string,
  contents: string
): Promise<string | null> {
  const path = await writeTerminalMcpLaunchFile(agent, contents, extension)
  if (!launch.wsl) {
    return path
  }
  const distro = await resolveWslDistroName(launch.wsl.distro)
  return wslGuestDrivePath(distro, path)
}

/** Basename of a launch file path (host or WSL guest) for tracking live references. */
export function launchFileBasename(path: string | null): string | undefined {
  return path?.split(/[\\/]/).pop() || undefined
}

/** `args` after the executable (or `subcommand`), or with `beforeTerminatorOf` after the launch's
 *  own args, before that agent's `--`. */
export function withArgs(
  launch: TerminalMcpLaunch,
  executables: readonly string[],
  args: readonly string[],
  subcommand?: string,
  beforeTerminatorOf?: AgentType
): string | null {
  const findIndex = (tokens: readonly string[], shell: AgentStartupShell): number =>
    findAgentExecutableIndex(tokens, shell, (token) => isAgentExecutableToken(token, executables))
  const quotedArgs = args.map((arg) => ` ${quoteStartupArg(arg, launch.shell)}`).join('')
  return beforeTerminatorOf
    ? withArgsBeforeAgentTerminator(
        launch.command,
        launch.shell,
        findIndex,
        quotedArgs,
        beforeTerminatorOf,
        subcommand
      )
    : withArgsAfterAgentExecutable(launch.command, launch.shell, findIndex, quotedArgs, subcommand)
}

export const NOT_PLAIN = 'its launch command isn’t a plain call of the CLI'

/** The env the CLI will run with: process env overlaid by launch env, with `envToDelete` removed,
 *  then the resume folder its command gives `claude`. */
export function effectiveLaunchEnv(
  launch: Pick<TerminalMcpLaunch, 'env' | 'envToDelete' | 'command' | 'shell'>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const base: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      base[key] = value
    }
  }
  const deletions = launch.envToDelete
  if (deletions?.length) {
    if (platform === 'win32') {
      const deleted = new Set(deletions.map((key) => key.toUpperCase()))
      for (const key of Object.keys(base)) {
        if (deleted.has(key.toUpperCase())) {
          delete base[key]
        }
      }
    } else {
      for (const key of deletions) {
        delete base[key]
      }
    }
  }
  // Keep explicit launch vars when `envToDelete` only names an opposite-case inherited alias.
  const explicit = deletions?.length
    ? Object.fromEntries(Object.entries(launch.env).filter(([key]) => !deletions.includes(key)))
    : launch.env
  const merged = overlayEnvironmentVariables(base, explicit, platform)
  return withClaudeResumeFolderEnv(merged, launch.command, launch.shell)
}

/** Loopback bypass (both spellings, preserving explicit or configured global bypass rules) plus optional relay token. */
export function terminalMcpRelayEnv(
  env: Readonly<Record<string, string>>,
  envToDelete: readonly string[],
  tools: SessionMcpTools,
  tokenInEnv: boolean,
  networkProxySettings?: NetworkProxySettings
): Record<string, string> {
  if (!tools.relayed) {
    return {}
  }
  const explicitNoProxy = Object.entries(env).filter(
    ([key, value]) =>
      value !== undefined && key.toUpperCase() === 'NO_PROXY' && !envToDelete.includes(key)
  )
  const configuredNoProxy = buildConfiguredProxyEnv(networkProxySettings).NO_PROXY
  const given = (key: 'NO_PROXY' | 'no_proxy'): Record<string, string> => {
    const value = envToDelete.includes(key) ? undefined : process.env[key]
    return value === undefined ? {} : { [key]: value }
  }
  // Seed global bypass rules before local-PTY buildPtyHostEnv runs so both global and loopback rules survive.
  const seed =
    explicitNoProxy.length > 0
      ? { NO_PROXY: explicitNoProxy.map(([, value]) => value).join(',') }
      : configuredNoProxy !== undefined
        ? { NO_PROXY: configuredNoProxy }
        : { ...given('NO_PROXY'), ...given('no_proxy') }
  const merged = withSessionMcpToolsEnv(seed, tools)
  const token = tools.env[MCP_TOKEN_ENV]
  return {
    NO_PROXY: merged.NO_PROXY!,
    no_proxy: merged.no_proxy!,
    ...(tokenInEnv && token ? { [MCP_TOKEN_ENV]: token } : {})
  }
}

/** A skip unless the CLI meets `requirement`; agent-wide only when it's proven too old. */
export async function cliRefusal(
  launch: TerminalMcpLaunch,
  executable: string,
  requirement: TerminalMcpCliRequirement,
  tooOld: string
): Promise<TerminalMcpDelivery | null> {
  // A WSL distro's CLI is asked in the distro, as its login PATH finds it.
  const fact = launch.wsl
    ? await terminalMcpCliSupportsInWsl(executable, requirement, launch.wsl.distro, launch.cwd)
    : await terminalMcpCliSupports(executable, requirement, effectiveLaunchEnv(launch), launch.cwd)
  return fact === 'supported'
    ? null
    : fact === 'unsupported'
      ? skip(tooOld, true)
      : skip('its CLI’s options couldn’t be checked in time')
}

/** Whether Claude's organization settings, as a chat or a terminal last learned them, refuse it. */
export async function claudeRefusesMcpConfig(
  launch: TerminalMcpLaunch,
  executable: string
): Promise<boolean> {
  if (launch.wsl) {
    return false
  }
  const env = effectiveLaunchEnv(launch)
  if (await isClaudeSideloadingRefused({ env })) {
    return true
  }
  const command = await resolveCommandOnLocalPath(executable, {
    env,
    ...(launch.cwd ? { cwd: launch.cwd } : {})
  }).catch(() => null)
  if (!command) {
    return false
  }
  const fact = await claudeCliFlagSupport.check(
    CLAUDE_MCP_CONFIG_FLAG,
    { command, cwd: launch.cwd ?? homedir(), env },
    CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
    false
  )
  return fact === 'unsupported'
}

/** Resolves the effective cwd after any setup `cd` prefixes; `{ ok: false }` when unresolvable. */
export function resolveAgentCommandCwd(
  slice: UnwrappedAgentCommandSlice,
  baseCwd: string | undefined
): { ok: true; cwd: string | undefined } | { ok: false } {
  if (slice.unsafeSetupDir) {
    return { ok: false }
  }
  let cwd = baseCwd
  for (const dir of slice.setupDirs) {
    if (isAbsolute(dir)) {
      cwd = dir
    } else if (cwd) {
      cwd = resolve(cwd, dir)
    } else {
      return { ok: false }
    }
  }
  return { ok: true, cwd }
}
