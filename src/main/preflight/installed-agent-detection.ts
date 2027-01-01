// orca skills loads detection outside Electron; exclude integration-client dependencies.
import { homedir } from 'node:os'
import path from 'node:path'
import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import {
  getTuiAgentDetectionProbeCommands,
  isDetectionUnsupportedInRuntime,
  KNOWN_TUI_AGENT_DETECTION_COMMANDS,
  resolveDetectedTuiAgentIds,
  type TuiAgentDetectionCommand
} from '#shared/agent-launch/catalog/tui-agent-detection-commands'
import { hydrateShellPathForAgentDetection } from '../command-path/agent-detection-shell-path'
import { getPreflightWslTarget, type PreflightRuntimeContext } from './preflight-runtime-target'
import { detectAgentCommandsOnHost } from './agent-command-detection'
import { normalizeDisabledTuiAgents } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { TuiAgentDetectionRuntime } from '#shared/agent-launch/catalog/tui-agent-config-types'
import { extractExecutableToken } from '#shared/agent-launch/installation/managed-agent-command-token'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  customCliDetectCommand,
  type CustomCliAgentConfig
} from '#shared/agent-launch/custom-cli-agents'
import type { InstalledCustomCliAgent } from '#shared/rpc-contract/preflight/preflight-rpc-results'
import { readInstalledManagedAgents } from './managed-agent-detection'
import { resolveStepCodeCommand } from './step-code-executable'

export type InstalledAgentDetectionOptions = {
  /** Agents disabled in Settings → Agents. Background callers skip probing them entirely. */
  disabledTuiAgents?: readonly TuiAgent[]
  /** Settings → Agents command overrides on this host; a resolvable override counts as installed. */
  agentCmdOverrides?: Partial<Record<TuiAgent, string>> | null
  /** Probe only this agent, for a caller that checks one agent rather than listing them all. */
  onlyTuiAgent?: TuiAgent
  /** Passive revalidation: reuse already-hydrated Windows registry PATH and Codex app dirs without new queries. */
  useCachedPathOnly?: boolean
}

function activeDetectionCommands(
  options?: InstalledAgentDetectionOptions
): TuiAgentDetectionCommand[] {
  const disabled = new Set(normalizeDisabledTuiAgents(options?.disabledTuiAgents))
  const only = options?.onlyTuiAgent
  if (disabled.size === 0 && !only) {
    return KNOWN_TUI_AGENT_DETECTION_COMMANDS
  }
  // A disabled agent is not a detection result even when another agent probes the same command.
  return KNOWN_TUI_AGENT_DETECTION_COMMANDS.filter(
    (command) => !disabled.has(command.id) && (!only || command.id === only)
  )
}

/** Options carrying only configured overrides, so hosts without any keep the plain PATH probe. */
export function agentCommandOverrideDetectionOptions(
  overrides: InstalledAgentDetectionOptions['agentCmdOverrides']
): InstalledAgentDetectionOptions | undefined {
  return overrides && Object.values(overrides).some((command) => command?.trim())
    ? { agentCmdOverrides: overrides }
    : undefined
}

type OverrideProbe = { command: string; requiredCommands: string[] }

function overrideExecutableToken(
  override: string | undefined,
  platform: NodeJS.Platform
): string | null {
  // PowerShell needs `& "C:\path with spaces\agy.exe"` to run a quoted path; the call operator is not the executable.
  const input = platform === 'win32' ? override?.trim().replace(/^&\s+/, '') : override
  const token = extractExecutableToken(input, { platform })
  // Probing only stats the path (WSL quotes it), so reject just what cannot name a file.
  return token && !/[\0\r\n]/.test(token) ? token : null
}

/** Each enabled agent's override executable, probed on the same host as the default commands. */
function overrideProbeCommands(
  commands: readonly TuiAgentDetectionCommand[],
  overrides: InstalledAgentDetectionOptions['agentCmdOverrides'],
  runtime: TuiAgentDetectionRuntime
): Map<TuiAgent, OverrideProbe> {
  const probes = new Map<TuiAgent, OverrideProbe>()
  if (!overrides) {
    return probes
  }
  const platform = runtime === 'wsl' ? 'linux' : process.platform
  const supported = commands.filter((command) => !isDetectionUnsupportedInRuntime(command, runtime))
  for (const id of new Set(supported.map((command) => command.id))) {
    if (id === 'step.code') {
      continue
    }
    const token = overrideExecutableToken(overrides[id], platform)
    if (!token) {
      continue
    }
    // The terminal shell expands `~`; the WSL probe runs unexpanded, so only expand on this machine.
    const command =
      runtime !== 'wsl' &&
      (token.startsWith('~/') || (platform === 'win32' && token.startsWith('~\\')))
        ? path.join(homedir(), token.slice(2))
        : token
    const own = supported.filter((entry) => entry.id === id)
    const ownCommands = new Set(own.map((entry) => entry.cmd))
    // The override replaces the agent's own binary, not a separate CLI it depends on.
    const requiredCommands = own
      .flatMap((entry) => entry.requiredCommands ?? [])
      .filter((required) => !ownCommands.has(required))
    probes.set(id, { command, requiredCommands })
  }
  return probes
}

async function detectInstalledAgentsInternal(
  context: PreflightRuntimeContext | undefined,
  options: InstalledAgentDetectionOptions | undefined,
  customCliEntries: readonly CustomCliAgentConfig[]
): Promise<{ agents: TuiAgent[]; customCliAgents: InstalledCustomCliAgent[] }> {
  const wsl = getPreflightWslTarget(context)
  const runtime = wsl ? 'wsl' : process.platform
  const commands = activeDetectionCommands(options)
  // Why: a CLI outside PATH (e.g. agy in a custom install dir) is reachable only through its override.
  const overrides = overrideProbeCommands(commands, options?.agentCmdOverrides, runtime)
  const customProbes = customCliEntries.flatMap((entry) => {
    const command = customCliProbeCommand(entry, runtime)
    return command ? [{ entry, command }] : []
  })
  const probeCommands = [
    ...new Set([
      ...getTuiAgentDetectionProbeCommands(commands, runtime),
      ...[...overrides.values()].map((probe) => probe.command),
      ...customProbes.map((probe) => probe.command)
    ])
  ]
  const found = await detectAgentCommandsOnHost(probeCommands, {
    context,
    ...(options?.useCachedPathOnly ? { useCachedPathOnly: true } : {})
  })
  const detected = resolveDetectedTuiAgentIds(commands, found, runtime)
  // Orca's own copies live on this host, not in a WSL guest; terminals get their folders on PATH.
  if (runtime !== 'wsl') {
    const enabled = new Set(commands.map((command) => command.id))
    for (const id of await readInstalledManagedAgents()) {
      if (isTuiAgent(id) && enabled.has(id) && !detected.includes(id)) {
        detected.push(id)
      }
    }
  }
  for (const [id, probe] of overrides) {
    if (
      !detected.includes(id) &&
      found.has(probe.command) &&
      probe.requiredCommands.every((required) => found.has(required))
    ) {
      detected.push(id)
    }
  }
  const customCliAgents = customProbes
    .filter((probe) => found.has(probe.command))
    .map(({ entry }) => ({ id: entry.id, name: entry.name }))
  const step = options?.agentCmdOverrides?.['step.code']?.trim()
  if ((detected.includes('step.code') || step) && commands.some(({ id }) => id === 'step.code')) {
    // Inventory has no pane shell. A saved Windows path can use any supported quoting;
    // the launch still verifies it only in the actual pane shell.
    const shells: AgentStartupShell[] =
      runtime === 'win32' ? (step ? ['powershell', 'cmd', 'posix'] : ['powershell']) : ['posix']
    for (const shell of shells) {
      if (await resolveStepCodeCommand(step || 'step', { shell, wsl })) {
        return {
          agents: detected.includes('step.code') ? detected : [...detected, 'step.code'],
          customCliAgents
        }
      }
    }
    return { agents: detected.filter((id) => id !== 'step.code'), customCliAgents }
  }
  return { agents: detected, customCliAgents }
}

export async function detectInstalledAgents(
  context?: PreflightRuntimeContext,
  options?: InstalledAgentDetectionOptions
): Promise<TuiAgent[]> {
  return (await detectInstalledAgentsInternal(context, options, [])).agents
}

export async function detectInstalledAgentsWithShellPathHydration(
  context?: PreflightRuntimeContext,
  options?: InstalledAgentDetectionOptions
): Promise<TuiAgent[]> {
  await hydrateShellPathForAgentDetection(context)
  return detectInstalledAgents(context, options)
}

/** Hydrates PATH and probes built-in and saved custom CLI executables in a single batch. */
export async function detectInstalledAgentsAndCustomCliWithShellPathHydration(
  context: PreflightRuntimeContext | undefined,
  options: InstalledAgentDetectionOptions | undefined,
  customCliEntries: readonly CustomCliAgentConfig[]
): Promise<{ agents: TuiAgent[]; customCliAgents: InstalledCustomCliAgent[] }> {
  await hydrateShellPathForAgentDetection(context)
  return detectInstalledAgentsInternal(context, options, customCliEntries)
}

function customCliProbeCommand(
  entry: CustomCliAgentConfig,
  runtime: TuiAgentDetectionRuntime
): string | null {
  const token = customCliDetectCommand(entry)
  if (!token || /[\0\r\n]/.test(token)) {
    return null
  }
  const platform = runtime === 'wsl' ? 'linux' : process.platform
  return runtime !== 'wsl' &&
    (token.startsWith('~/') || (platform === 'win32' && token.startsWith('~\\')))
    ? path.join(homedir(), token.slice(2))
    : token
}
