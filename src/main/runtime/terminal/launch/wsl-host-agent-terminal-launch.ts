import {
  isWslHostOrcadProcess,
  isWslHostOrcadProcessAsync
} from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import {
  resolveGuestNativeAgentCommand,
  resolveGuestNativeAgentCommandAsync
} from '../../../codex-cli/command'
import {
  isWindowsOnlyAgentCommand,
  windowsOnlyCliMessage
} from '../../../codex-cli/windows-only-agent-cli'
import type { AgentStartupPlanInputs } from '../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import {
  getTuiAgentDetectCommands,
  getTuiAgentLaunchCommand,
  TUI_AGENT_CONFIG
} from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { getOrcaCliCommandNameForPlatform } from '../../../../shared/cli/orca-cli-command-name'
import { hasExplicitTuiLaunchCommand } from '../../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import {
  quoteStartupArg,
  resolveStartupShell,
  type AgentStartupShell
} from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'

export type WslHostAgentProbe = {
  isWslHost?: boolean
  mounts?: readonly string[]
  homePath?: string
}

/** Only a Windows copy of a CLI the launch needs exists; callers that degrade (cold restore) catch this. */
export class WslHostWindowsOnlyAgentError extends Error {}

type WslHostAgentCommandArgs = {
  agent: TuiAgent
  cmdOverrides: Partial<Record<TuiAgent, string>>
  platform: NodeJS.Platform
  shell?: AgentStartupShell
  isRemote?: boolean
}

/**
 * On a WSL-host orcad, launch the stock agent by its distro path, or refuse when only a Windows copy
 * exists, as chat does; a bare name would reach the Windows shim through PATH interop. The PTY env is
 * untouched. Unchanged off a WSL host, for remote launches, and under an explicit Command setting.
 */
export function resolveWslHostAgentLaunchInputs(
  inputs: AgentStartupPlanInputs,
  pathEnv?: string,
  probe: WslHostAgentProbe = {}
): AgentStartupPlanInputs {
  const cmdOverrides = resolveWslHostAgentCmdOverrides(inputs, pathEnv, probe)
  return cmdOverrides === inputs.cmdOverrides ? inputs : { ...inputs, cmdOverrides }
}

/**
 * {@link resolveWslHostAgentLaunchInputs} for a workspace being created, its PATH lookups off the event
 * loop. Only the Windows-only refusal may stop a create: a failed lookup leaves the inputs unchanged.
 */
export async function resolveWslHostAgentLaunchInputsAsync<Inputs extends WslHostAgentCommandArgs>(
  inputs: Inputs
): Promise<Inputs> {
  try {
    if (!appliesToLaunch(inputs) || !(await isWslHostOrcadProcessAsync())) {
      return inputs
    }
    const lookup = stockProgramLookup(inputs.agent, inputs.platform, inputs.shell)
    const options = { platform: inputs.platform }
    let step = lookup.next()
    while (!step.done) {
      step = lookup.next(await resolveGuestNativeAgentCommandAsync(step.value, options))
    }
    return step.value ? { ...inputs, cmdOverrides: withStockHead(inputs, step.value) } : inputs
  } catch (error) {
    if (error instanceof WslHostWindowsOnlyAgentError) {
      throw error
    }
    console.warn('[wsl-host] could not look up the agent before the create', error)
    return inputs
  }
}

/** The same rule for builders that take the override map directly (fork); same map when unchanged. */
export function resolveWslHostAgentCmdOverrides(
  args: WslHostAgentCommandArgs,
  pathEnv?: string,
  probe: WslHostAgentProbe = {}
): Partial<Record<TuiAgent, string>> {
  if (!appliesOnWslHost(args, probe)) {
    return args.cmdOverrides
  }
  const head = resolveWslHostStockProgram(args.agent, args.platform, args.shell, pathEnv, probe)
  return head ? withStockHead(args, head) : args.cmdOverrides
}

function withStockHead(
  { agent, platform, cmdOverrides }: WslHostAgentCommandArgs,
  head: string
): Partial<Record<TuiAgent, string>> {
  const [, ...rest] = getTuiAgentLaunchCommand(TUI_AGENT_CONFIG[agent], platform).split(' ')
  return { ...cmdOverrides, [agent]: [head, ...rest].join(' ') }
}

/** Resumes also replay the command a launch recorded; a recorded stock name gets the same rule. */
export function resolveWslHostAgentResumeInputs<
  T extends WslHostAgentCommandArgs & { agentCommand?: string | null }
>(args: T, pathEnv?: string, probe: WslHostAgentProbe = {}): T {
  const recorded = args.agentCommand?.trim()
  if (!recorded) {
    const cmdOverrides = resolveWslHostAgentCmdOverrides(args, pathEnv, probe)
    return cmdOverrides === args.cmdOverrides ? args : { ...args, cmdOverrides }
  }
  const [program, ...rest] = recorded.split(' ')
  // Absolute or custom recorded commands are the user's (or already pinned); leave them.
  if (
    !appliesOnWslHost(args, probe) ||
    !getTuiAgentDetectCommands(TUI_AGENT_CONFIG[args.agent]).includes(program)
  ) {
    return args
  }
  const head = resolveWslHostStockProgram(args.agent, args.platform, args.shell, pathEnv, probe)
  return head ? { ...args, agentCommand: [head, ...rest].join(' ') } : args
}

function appliesOnWslHost(args: WslHostAgentCommandArgs, probe: WslHostAgentProbe): boolean {
  return (probe.isWslHost ?? isWslHostOrcadProcess()) && appliesToLaunch(args)
}

function appliesToLaunch(args: WslHostAgentCommandArgs): boolean {
  return (
    !args.isRemote &&
    !hasExplicitTuiLaunchCommand({ agentCmdOverrides: args.cmdOverrides }, args.agent)
  )
}

/** The shell-quoted distro path of the agent's stock program; null to leave the launch as is. */
function resolveWslHostStockProgram(
  agent: TuiAgent,
  platform: NodeJS.Platform,
  shell: AgentStartupShell | undefined,
  pathEnv: string | undefined,
  probe: WslHostAgentProbe
): string | null {
  const options = { pathEnv, platform, ...(probe.homePath ? { homePath: probe.homePath } : {}) }
  const lookup = stockProgramLookup(agent, platform, shell)
  let step = lookup.next()
  while (!step.done) {
    step = lookup.next(resolveGuestNativeAgentCommand(step.value, options, probe.mounts))
  }
  return step.value
}

/** Yields each command name to resolve in the distro and takes its path back; sync and async callers drive it. */
function* stockProgramLookup(
  agent: TuiAgent,
  platform: NodeJS.Platform,
  shell: AgentStartupShell | undefined
): Generator<string, string | null, string> {
  const config = TUI_AGENT_CONFIG[agent]
  const [program] = getTuiAgentLaunchCommand(config, platform).split(' ')
  // A CLI the agent runs under its own command (Agent Teams' claude, dsh's dsh) can't be Windows-only either.
  for (const name of config.detectRequiredCommands ?? []) {
    const required = yield name
    if (isWindowsOnlyAgentCommand(required)) {
      throw windowsOnlyRefusal(required, name, agent)
    }
  }
  // Wrapper launches (Agent Teams runs Orca's CLI as `orca` or `orca-ide`) keep their command.
  if (
    program !== config.detectCmd ||
    getTuiAgentDetectCommands(config).includes(getOrcaCliCommandNameForPlatform(platform))
  ) {
    return null
  }
  let windowsOnly: string | null = null
  // A native alias (qoder for qodercli) beats a Windows-only primary name.
  for (const name of getTuiAgentDetectCommands(config)) {
    const candidate = yield name
    if (isWindowsOnlyAgentCommand(candidate)) {
      windowsOnly ??= candidate
    } else if (candidate !== name) {
      return quoteStartupArg(candidate, resolveStartupShell(platform, shell))
    }
  }
  if (windowsOnly) {
    throw windowsOnlyRefusal(windowsOnly, agent, agent)
  }
  return null
}

function windowsOnlyRefusal(
  command: string,
  cli: string,
  agent: TuiAgent
): WslHostWindowsOnlyAgentError {
  return new WslHostWindowsOnlyAgentError(
    `${windowsOnlyCliMessage(command, cli)} Or set the ${agent} Command setting to a program inside the distro.`
  )
}
