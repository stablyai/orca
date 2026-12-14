import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { delimiter, isAbsolute, posix, win32 } from 'node:path'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  expandHomeArgs,
  isSpawnableCommand,
  pathEnvRelativeTo,
  resolveExecutableCommand,
  type resolveCliCommand
} from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import * as cliAsync from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { isCodexAppFallback } from '../../../shared/shell/command-resolution/codex-app-launcher'
import * as overridePlan from '../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import '../agent-session-wire/providers/structured-agent-session-adapter'
import * as failureDiag from '../../../shared/agent-session/failures/agent-session-failure'
import * as preSpawnError from '../agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  guestNativePathEnv,
  readGuestWindowsDriveMountsAsync,
  resolveGuestNativeProgram,
  resolveGuestNativeProgramAsync,
  withoutWindowsDriveMountDirs
} from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { managedAgentCommandFor } from '../../managed-agent-cli/managed-agent-cli-registry'
import { checkActiveAgentCommand } from '../../../shared/shell/command-resolution/version-manager-shims'

export type StructuredAgentResolutionOperation = {
  deadline?: number
  current?: () => boolean
  signal?: AbortSignal
}

export function resolutionSignal(
  signal?: AbortSignal,
  operation?: StructuredAgentResolutionOperation
): AbortSignal | undefined {
  if (signal && operation?.signal && signal !== operation.signal) {
    return AbortSignal.any([signal, operation.signal])
  }
  return signal ?? operation?.signal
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
  const plan = overridePlan.structuredAgentCommandPlan(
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
  const plan = overridePlan.structuredAgentCommandPlan(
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
  const command = await cliAsync.resolveExecutableCommandAsync(plan.program, {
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
    const refusal = new preSpawnError.AgentSessionPreSpawnError(
      `the ${agent} Command setting is not a runnable program`,
      { reason: 'agentCommandNotRunnable' }
    )
    // Shell syntax keeps the general sentence, which says how to fix it; only a name not found is named.
    const plan = invocation ? null : overridePlan.structuredAgentCommandPlan(configured, platform)
    throw plan
      ? failureDiag.withProviderDiagnostic(
          refusal,
          failureDiag.providerDiagnostic(
            `'${plan.program}' isn't a program Orca can find`,
            'person'
          )
        )
      : refusal
  }
  const { program, ...resolved } = invocation
  return {
    ...resolved,
    configuredProgram: (platform === 'win32' ? win32 : posix).basename(program)
  }
}

function finalizeStockCommand(
  agent: TuiAgent,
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
    throw new preSpawnError.AgentSessionPreSpawnError(
      `${command} is installed only on Windows, not in WSL ${process.env.WSL_DISTRO_NAME ?? 'distro'}`,
      { reason: 'cliMissing' }
    )
  }
  return { command: resolved, prefixArgs: [] }
}

/** Read live settings on every lookup; invalid explicit commands must refuse instead of launching stock CLI. */
export function resolveStructuredAgentCommand(
  agent: TuiAgent,
  settings: CommandSettings,
  options: CommandOptions = {},
  stock: { command?: string; resolve?: typeof resolveCliCommand } = {}
): StructuredAgentCommand {
  if (!overridePlan.hasExplicitTuiLaunchCommand(settings, agent)) {
    // WSL PATH may contain drive-mounted Windows shims after native entries.
    const command = stock.command ?? agent
    const resolved = resolveGuestNativeProgram(command, options, stock.resolve)
    return finalizeStockCommand(agent, command, resolved, options)
  }
  return finalizeOverride(agent, settings, options, resolveOverride(agent, settings, options))
}

/** Async counterpart to resolveStructuredAgentCommand, keeping PATH stats off the main thread. */
export async function resolveStructuredAgentCommandAsync(
  agent: TuiAgent,
  settings: CommandSettings,
  options: CommandOptions = {},
  stock: { command?: string } = {}
): Promise<StructuredAgentCommand> {
  if (!overridePlan.hasExplicitTuiLaunchCommand(settings, agent)) {
    const command = stock.command ?? agent
    const resolved = await resolveGuestNativeProgramAsync(command, options)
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
  agent?: TuiAgent
}

/** Whether spawning bare `program` in `cwd` would miss: the spawn searches only PATH, and a
 *  relative or empty POSIX entry there under `cwd`. */
export async function bareCommandAbsentFromSpawnPath(
  program: string,
  pathEnv: string | undefined,
  cwd: string,
  signal?: AbortSignal,
  env?: NodeJS.ProcessEnv
): Promise<boolean> {
  const shimEnv = env ?? (pathEnv !== undefined ? { ...process.env, PATH: pathEnv } : process.env)
  if (/[\\/]/.test(program)) {
    return (
      isAbsolute(program) && !(await checkActiveAgentCommand(program, shimEnv, () => cwd, signal))
    )
  }
  const found = await cliAsync.resolveCliCommandAsync(program, {
    pathEnv: pathEnvRelativeTo(pathEnv, cwd),
    installDirAllowed: () => false,
    ...(signal ? { signal } : {})
  })
  return !isAbsolute(found) || !(await checkActiveAgentCommand(found, shimEnv, () => cwd, signal))
}

/** On a miss, await a shell refresh started after this lookup and retry once; found programs never wait. */
export async function resolveAgainAfterRefreshOnMissingProgram<
  T extends { command: string; configuredProgram?: string }
>(
  resolve: () => Promise<T>,
  refreshAfterMiss: ((askedAt: number) => Promise<void>) | undefined,
  search: ProgramSearch<T>,
  operation?: StructuredAgentResolutionOperation
): Promise<T> {
  assertStructuredAgentResolutionCurrent(operation)
  const signal = resolutionSignal(search.signal, operation)
  const attempt = async (): Promise<T> => {
    const resolved = await waitForPromiseWithSignal(resolve(), signal)
    assertStructuredAgentResolutionCurrent(operation)
    if (await checkActiveAgentCommand(resolved.command, search.env(resolved), search.cwd, signal)) {
      return resolved
    }
    const managed =
      !resolved.configuredProgram && search.agent ? managedAgentCommandFor(search.agent) : null
    if (managed) {
      return { ...resolved, command: managed }
    }
    const isOverride = Boolean(resolved.configuredProgram)
    throw new preSpawnError.AgentSessionPreSpawnError(
      isOverride
        ? `the ${search.agent ?? 'agent'} Command setting is not a runnable program`
        : `${search.agent ?? resolved.command} is not active in the current environment`,
      { reason: isOverride ? 'agentCommandNotRunnable' : 'cliMissing' }
    )
  }
  if (!refreshAfterMiss) {
    return attempt()
  }
  const askedAt = Date.now()
  try {
    const resolved = await attempt()
    const env = search.env(resolved)
    const relative = /[\\/]/.test(resolved.command)
      ? null
      : (env?.PATH ?? env?.Path ?? '')
          .split(delimiter)
          .map((e) => e.trim())
          .filter((e) => e && !isAbsolute(e))
    if (
      relative === null ||
      (relative.length > 0 &&
        !(await waitForPromiseWithSignal(
          bareCommandAbsentFromSpawnPath(
            resolved.command,
            relative.join(delimiter),
            (await waitForPromiseWithSignal(Promise.resolve(search.cwd?.()), signal)) ??
              process.cwd(),
            signal,
            env
          ),
          signal
        )))
    ) {
      return resolved
    }
  } catch (error) {
    if (
      !preSpawnError.isAgentSessionPreSpawnError(error) ||
      (error.reason !== 'agentCommandNotRunnable' && error.reason !== 'cliMissing')
    ) {
      throw error
    }
  }
  assertStructuredAgentResolutionCurrent(operation)
  await waitForPromiseWithSignal(refreshAfterMiss(askedAt), signal)
  assertStructuredAgentResolutionCurrent(operation)
  return attempt()
}
