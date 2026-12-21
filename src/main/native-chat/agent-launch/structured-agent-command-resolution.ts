import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { isAbsolute, posix, win32 } from 'node:path'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  isCustomAcpAgentId,
  type CustomAcpAgentId
} from '../../../shared/agent-launch/custom-acp/custom-acp-agent'
import {
  expandHomeArgs,
  isSpawnableCommand,
  pathEnvRelativeTo,
  resolveExecutableCommand,
  type resolveCliCommand
} from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  resolveCliCommandAsync,
  resolveExecutableCommandAsync
} from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { isCodexAppFallback } from '../../../shared/shell/command-resolution/codex-app-launcher'
import {
  hasExplicitTuiLaunchCommand,
  structuredAgentCommandPlan
} from '../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import '../agent-session-wire/providers/structured-agent-session-adapter'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import {
  AgentSessionPreSpawnError,
  isAgentSessionPreSpawnError
} from '../agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  guestNativePathEnv,
  readGuestWindowsDriveMountsAsync,
  resolveGuestNativeProgram,
  resolveGuestNativeProgramAsync,
  withoutWindowsDriveMountDirs
} from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { managedAgentCommandFor } from '../../managed-agent-cli/managed-agent-cli-registry'
import { readWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'

export type StructuredAgentResolutionOperation = {
  deadline?: number
  current?: () => boolean
  signal?: AbortSignal
}

export function resolutionSignal(
  signal?: AbortSignal,
  operation?: StructuredAgentResolutionOperation
): AbortSignal | undefined {
  return signal && operation?.signal && signal !== operation.signal
    ? AbortSignal.any([signal, operation.signal])
    : (signal ?? operation?.signal)
}

export function assertStructuredAgentResolutionCurrent(
  operation?: StructuredAgentResolutionOperation
): void {
  operation?.signal?.throwIfAborted()
  if (
    operation?.current?.() === false ||
    (operation?.deadline !== undefined && Date.now() >= operation.deadline)
  ) {
    throw new Error('Agent resolution operation ended')
  }
}

/** `antigravityChatAuth` picks the home a host backend launches agy in. */
export type StructuredAgentCommandSettings = Partial<
  Pick<GlobalSettings, 'agentCmdOverrides' | 'agentDefaultEnv' | 'antigravityChatAuth'>
>
type CommandSettings = StructuredAgentCommandSettings
type CommandOptions = NonNullable<Parameters<typeof resolveExecutableCommand>[1]>

function resolveOverride(
  agent: TuiAgent,
  settings: CommandSettings | null | undefined,
  options: CommandOptions
) {
  const plan = structuredAgentCommandPlan(
    settings?.agentCmdOverrides?.[agent] ?? '',
    options.platform ?? process.platform
  )
  const overlay = settings?.agentDefaultEnv?.[agent]
  const command = plan
    ? resolveExecutableCommand(plan.program, {
        ...options,
        pathEnv: guestNativePathEnv(options.pathEnv ?? overlay?.PATH ?? overlay?.Path)
      })
    : null
  return command && plan
    ? {
        command,
        prefixArgs: expandHomeArgs(plan.prefixArgs, options.homePath),
        program: plan.program
      }
    : null
}

export type StructuredAgentCommand = {
  command: string
  prefixArgs: string[]
  /** The name of the program the user's Command runs, never its arguments; absent for the stock CLI. */
  configuredProgram?: string
}

async function resolveOverrideAsync(
  agent: TuiAgent,
  settings: CommandSettings | null | undefined,
  options: CommandOptions
) {
  const plan = structuredAgentCommandPlan(
    settings?.agentCmdOverrides?.[agent] ?? '',
    options.platform ?? process.platform
  )
  if (!plan) {
    return null
  }
  const overlay = settings?.agentDefaultEnv?.[agent]
  options.signal?.throwIfAborted()
  const mounts = await readGuestWindowsDriveMountsAsync()
  options.signal?.throwIfAborted()
  const rawPath = options.pathEnv ?? overlay?.PATH ?? overlay?.Path
  const effectivePath = mounts.length === 0 ? rawPath : (rawPath ?? process.env.PATH ?? null)
  const command = await resolveExecutableCommandAsync(plan.program, {
    ...options,
    pathEnv:
      mounts.length === 0 || effectivePath === null || effectivePath === undefined
        ? effectivePath
        : withoutWindowsDriveMountDirs(effectivePath, mounts)
  })
  return command
    ? {
        command,
        prefixArgs: expandHomeArgs(plan.prefixArgs, options.homePath),
        program: plan.program
      }
    : null
}

function finalizeOverride(
  agent: TuiAgent,
  settings: CommandSettings,
  options: CommandOptions,
  invocation: { command: string; prefixArgs: string[]; program: string } | null
): StructuredAgentCommand {
  const configured = settings.agentCmdOverrides?.[agent]?.trim() ?? ''
  const platform = options.platform ?? process.platform
  if (!invocation || !isSpawnableCommand(platform, invocation.command)) {
    const refusal = new AgentSessionPreSpawnError(
      `the ${agent} Command setting is not a runnable program`,
      { reason: 'agentCommandNotRunnable' }
    )
    // Shell syntax keeps the general sentence, which says how to fix it; only a name not found is named.
    const plan = invocation ? null : structuredAgentCommandPlan(configured, platform)
    throw plan
      ? withProviderDiagnostic(
          refusal,
          providerDiagnostic(`'${plan.program}' isn't a program Orca can find`, 'person')
        )
      : refusal
  }
  return {
    command: invocation.command,
    prefixArgs: invocation.prefixArgs,
    configuredProgram: (platform === 'win32' ? win32 : posix).basename(invocation.program)
  }
}

function finalizeStockCommand(
  agent: TuiAgent | CustomAcpAgentId,
  command: string,
  resolved: string | null,
  options: CommandOptions
): StructuredAgentCommand {
  // The user's own install wins; Orca's copy serves hosts that have none (and precedes desktop-app fallbacks).
  const managed =
    resolved === null ||
    !isAbsolute(resolved) ||
    (agent === 'codex' && isCodexAppFallback(resolved, options.pathEnv, options.platform))
      ? managedAgentCommandFor(agent)
      : null
  if (managed) {
    return { command: managed, prefixArgs: [] }
  }
  if (resolved === null) {
    throw new AgentSessionPreSpawnError(
      `${command} is installed only on Windows, not in WSL ${process.env.WSL_DISTRO_NAME ?? 'distro'}`,
      { reason: 'cliMissing' }
    )
  }
  return { command: resolved, prefixArgs: [] }
}

/** Read live settings on every lookup; invalid explicit commands must refuse instead of launching stock CLI. */
export function resolveStructuredAgentCommand(
  agent: TuiAgent | CustomAcpAgentId,
  settings: CommandSettings,
  options: CommandOptions = {},
  stock: { command?: string; resolve?: typeof resolveCliCommand } = {}
): StructuredAgentCommand {
  // A custom agent has no Command setting: its own command is the whole definition.
  if (isCustomAcpAgentId(agent) || !hasExplicitTuiLaunchCommand(settings, agent)) {
    // WSL PATH may contain drive-mounted Windows shims after native entries.
    const command = stock.command ?? agent
    // A custom agent's path names one file; PATH lookup would try it under each PATH entry first.
    const resolved =
      !stock.resolve && isCustomAcpAgentId(agent) && /[\\/]|^[A-Za-z]:/.test(command)
        ? (expandHomeArgs([command], options.homePath)[0] ?? command)
        : resolveGuestNativeProgram(command, options, stock.resolve)
    return finalizeStockCommand(agent, command, resolved, options)
  }
  return finalizeOverride(agent, settings, options, resolveOverride(agent, settings, options))
}

/** Async counterpart to resolveStructuredAgentCommand, keeping PATH stats off the main thread. */
export async function resolveStructuredAgentCommandAsync(
  agent: TuiAgent | CustomAcpAgentId,
  settings: CommandSettings,
  options: CommandOptions = {},
  stock: { command?: string } = {}
): Promise<StructuredAgentCommand> {
  // A custom agent has no Command setting: its own command is the whole definition.
  if (isCustomAcpAgentId(agent) || !hasExplicitTuiLaunchCommand(settings, agent)) {
    const command = stock.command ?? agent
    const resolved =
      isCustomAcpAgentId(agent) && /[\\/]|^[A-Za-z]:/.test(command)
        ? ((await resolveExecutableCommandAsync(command, options)) ?? command)
        : await resolveGuestNativeProgramAsync(command, options)
    return finalizeStockCommand(agent, command, resolved, options)
  }
  return finalizeOverride(
    agent,
    settings,
    options,
    await resolveOverrideAsync(agent, settings, options)
  )
}

export type ProgramSearch<T> = {
  signal?: AbortSignal
  env: (resolved: T) => NodeJS.ProcessEnv | undefined
  cwd?: () => Promise<string> | string
}

/** Whether spawning bare `program` in `cwd` would miss: the spawn searches only PATH, and a
 *  relative or empty POSIX entry there under `cwd`. */
export async function bareCommandAbsentFromSpawnPath(
  program: string,
  pathEnv: string | undefined,
  cwd: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (/[\\/]/.test(program)) {
    return false
  }
  const found = await resolveCliCommandAsync(program, {
    pathEnv: pathEnvRelativeTo(pathEnv, cwd),
    installDirAllowed: () => false,
    ...(signal ? { signal } : {})
  })
  return !isAbsolute(found)
}

/** Bare names may resolve only at spawn through a relative PATH entry under the launch cwd. */
async function foundNothing<T extends { command: string }>(
  resolved: T,
  search: ProgramSearch<T>,
  operation?: StructuredAgentResolutionOperation
): Promise<boolean> {
  if (/[\\/]/.test(resolved.command)) {
    return false
  }
  const env = search.env(resolved)
  const pathApi = process.platform === 'win32' ? win32 : posix
  const relative = (readWindowsDiscoveryPath(env) ?? env?.PATH ?? env?.Path ?? '')
    .split(pathApi.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry && !pathApi.isAbsolute(entry))
  if (relative.length === 0) {
    return true
  }
  const signal = resolutionSignal(search.signal, operation)
  const from =
    (await waitForPromiseWithSignal(Promise.resolve(search.cwd?.()), signal)) ?? process.cwd()
  assertStructuredAgentResolutionCurrent(operation)
  return waitForPromiseWithSignal(
    bareCommandAbsentFromSpawnPath(
      resolved.command,
      relative.join(pathApi.delimiter),
      from,
      signal
    ),
    signal
  )
}

/** On a miss, await a shell refresh started after this lookup and retry once; found programs never wait. */
export async function resolveAgainAfterRefreshOnMissingProgram<T extends { command: string }>(
  resolve: () => Promise<T>,
  refreshAfterMiss: ((askedAt: number) => Promise<void>) | undefined,
  search: ProgramSearch<T>,
  operation?: StructuredAgentResolutionOperation
): Promise<T> {
  assertStructuredAgentResolutionCurrent(operation)
  if (!refreshAfterMiss) {
    return waitForPromiseWithSignal(resolve(), search.signal)
  }
  const askedAt = Date.now()
  try {
    const resolved = await waitForPromiseWithSignal(resolve(), search.signal)
    assertStructuredAgentResolutionCurrent(operation)
    const missing = await foundNothing(resolved, search, operation)
    assertStructuredAgentResolutionCurrent(operation)
    if (!missing) {
      return resolved
    }
  } catch (error) {
    // cliMissing: only a Windows copy was found; a refreshed shell may now show a WSL install.
    if (
      !isAgentSessionPreSpawnError(error) ||
      (error.reason !== 'agentCommandNotRunnable' && error.reason !== 'cliMissing')
    ) {
      throw error
    }
  }
  assertStructuredAgentResolutionCurrent(operation)
  search.signal?.throwIfAborted()
  await waitForPromiseWithSignal(refreshAfterMiss(askedAt), search.signal)
  search.signal?.throwIfAborted()
  assertStructuredAgentResolutionCurrent(operation)
  return waitForPromiseWithSignal(resolve(), search.signal)
}
