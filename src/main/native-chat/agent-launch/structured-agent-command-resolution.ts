import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { delimiter, isAbsolute, posix, resolve as resolvePath, win32 } from 'node:path'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  expandHomeArgs,
  isSpawnableCommand,
  resolveExecutableCommand,
  type resolveCliCommand
} from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  resolveCliCommandAsync,
  resolveExecutableCommandAsync
} from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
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

export type StructuredAgentResolutionOperation = {
  deadline?: number
  current?: () => boolean
  signal?: AbortSignal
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

/** Read live settings on every lookup; invalid explicit commands must refuse instead of launching stock CLI. */
export function resolveStructuredAgentCommand(
  agent: TuiAgent,
  settings: CommandSettings,
  options: CommandOptions = {},
  stock: { command?: string; resolve?: typeof resolveCliCommand } = {}
): StructuredAgentCommand {
  if (!hasExplicitTuiLaunchCommand(settings, agent)) {
    // WSL PATH may contain drive-mounted Windows shims after native entries.
    const command = stock.command ?? agent
    const resolved = resolveGuestNativeProgram(command, options, stock.resolve)
    // The user's own install wins; Orca's copy serves hosts that have none.
    const managed =
      resolved === null || !isAbsolute(resolved) ? managedAgentCommandFor(agent) : null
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
  const configured = settings.agentCmdOverrides?.[agent]?.trim() ?? ''
  const platform = options.platform ?? process.platform
  const invocation = resolveOverride(agent, settings, options)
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
  const { program, ...resolved } = invocation
  return {
    ...resolved,
    configuredProgram: (platform === 'win32' ? win32 : posix).basename(program)
  }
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
  const overlay = settings?.agentDefaultEnv?.[agent]
  const mounts = await readGuestWindowsDriveMountsAsync()
  const rawPathEnv = options.pathEnv ?? overlay?.PATH ?? overlay?.Path
  const pathEnv =
    mounts.length === 0
      ? rawPathEnv
      : (rawPathEnv ?? process.env.PATH ?? null) === null
        ? null
        : withoutWindowsDriveMountDirs(rawPathEnv ?? process.env.PATH ?? '', mounts)
  const command = plan
    ? await resolveExecutableCommandAsync(plan.program, {
        ...options,
        pathEnv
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

/** Async counterpart to resolveStructuredAgentCommand for IPC/timer paths. */
export async function resolveStructuredAgentCommandAsync(
  agent: TuiAgent,
  settings: CommandSettings,
  options: CommandOptions = {},
  stock: { command?: string; resolve?: typeof resolveCliCommandAsync } = {}
): Promise<StructuredAgentCommand> {
  if (!hasExplicitTuiLaunchCommand(settings, agent)) {
    const command = stock.command ?? agent
    const resolved = await resolveGuestNativeProgramAsync(command, options, stock.resolve)
    const managed =
      resolved === null || !isAbsolute(resolved) ? managedAgentCommandFor(agent) : null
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
  const configured = settings.agentCmdOverrides?.[agent]?.trim() ?? ''
  const platform = options.platform ?? process.platform
  const invocation = await resolveOverrideAsync(agent, settings, options)
  if (!invocation || !isSpawnableCommand(platform, invocation.command)) {
    const refusal = new AgentSessionPreSpawnError(
      `the ${agent} Command setting is not a runnable program`,
      { reason: 'agentCommandNotRunnable' }
    )
    const plan = invocation ? null : structuredAgentCommandPlan(configured, platform)
    throw plan
      ? withProviderDiagnostic(
          refusal,
          providerDiagnostic(`'${plan.program}' isn't a program Orca can find`, 'person')
        )
      : refusal
  }
  const { program, ...resolved } = invocation
  return {
    ...resolved,
    configuredProgram: (platform === 'win32' ? win32 : posix).basename(program)
  }
}

export type ProgramSearch<T> = {
  signal?: AbortSignal
  env: (resolved: T) => NodeJS.ProcessEnv | undefined
  cwd?: () => Promise<string> | string
}

/** Bare names may resolve only at spawn through a relative PATH entry under the launch cwd. */
async function foundNothing<T extends { command: string }>(
  resolved: T,
  search: ProgramSearch<T>,
  operation?: StructuredAgentResolutionOperation
): Promise<boolean> {
  if (isAbsolute(resolved.command) || /[\\/]/.test(resolved.command)) {
    return false
  }
  const env = search.env(resolved)
  const relative = (env?.PATH ?? env?.Path ?? '')
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry && !isAbsolute(entry))
  if (relative.length === 0) {
    return true
  }
  const from =
    (await waitForPromiseWithSignal(Promise.resolve(search.cwd?.()), search.signal)) ??
    process.cwd()
  assertStructuredAgentResolutionCurrent(operation)
  const found = await resolveCliCommandAsync(resolved.command, {
    pathEnv: relative.map((entry) => resolvePath(from, entry)).join(delimiter),
    homePath: env?.HOME ?? env?.USERPROFILE
  })
  return !isAbsolute(found)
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
