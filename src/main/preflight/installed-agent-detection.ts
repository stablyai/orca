// orca skills loads detection outside Electron; exclude integration-client dependencies.
import { homedir } from 'node:os'
import path from 'node:path'
import {
  getTuiAgentDetectionProbeCommands,
  isDetectionUnsupportedInRuntime,
  KNOWN_TUI_AGENT_DETECTION_COMMANDS,
  resolveDetectedTuiAgentIds,
  type TuiAgentDetectionCommand
} from '../../shared/agent-launch/catalog/tui-agent-detection-commands'
import { hydrateShellPathForAgentDetection } from '../command-path/agent-detection-shell-path'
import { getPreflightWslTarget, type PreflightRuntimeContext } from './preflight-runtime-target'
import { detectAgentCommandsOnHost } from './agent-command-detection'
import { normalizeDisabledTuiAgents } from '../../shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { TuiAgentDetectionRuntime } from '../../shared/agent-launch/catalog/tui-agent-config-types'
import { extractExecutableToken } from '../../shared/agent-launch/installation/managed-agent-command-token'
import { isTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-config'
import { getAgentExecutableStaticIdentity } from '#shared/agent-launch/catalog/agent-executable-identity'
import { verifyDetectedAgentExecutable } from './agent-executable-identity'
import { readInstalledManagedAgents } from './managed-agent-detection'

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

export async function detectInstalledAgents(
  context?: PreflightRuntimeContext,
  options?: InstalledAgentDetectionOptions
): Promise<TuiAgent[]> {
  const runtime = getPreflightWslTarget(context) ? 'wsl' : process.platform
  const commands = activeDetectionCommands(options)
  // Why: a CLI outside PATH (e.g. agy in a custom install dir) is reachable only through its override.
  const overrides = overrideProbeCommands(commands, options?.agentCmdOverrides, runtime)
  const probeCommands = [
    ...new Set([
      ...getTuiAgentDetectionProbeCommands(commands, runtime),
      ...[...overrides.values()].map((probe) => probe.command)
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
  return verifyIdentityProbedAgents(detected, commands, found, runtime, options, context)
}

async function verifyIdentityProbedAgents(
  detected: TuiAgent[],
  commands: readonly TuiAgentDetectionCommand[],
  found: ReadonlySet<string>,
  runtime: TuiAgentDetectionRuntime,
  options: InstalledAgentDetectionOptions | undefined,
  context: PreflightRuntimeContext | undefined
): Promise<TuiAgent[]> {
  const supported = commands.filter((command) => !isDetectionUnsupportedInRuntime(command, runtime))
  const identityAgents = [...new Set(supported.map((command) => command.id))].filter(
    (id) => getAgentExecutableStaticIdentity(id) !== null
  )
  if (identityAgents.length === 0) {
    return detected
  }

  const verifiedByAgent = new Map<TuiAgent, boolean>()
  await Promise.all(
    identityAgents.map(async (id) => {
      const commandOverride = options?.agentCmdOverrides?.[id]?.trim()
      if (!commandOverride && !detected.includes(id)) {
        return
      }
      const own = supported.filter((entry) => entry.id === id)
      const ownCommands = new Set(own.map((entry) => entry.cmd))
      const requiredSatisfied = own
        .flatMap((entry) => entry.requiredCommands ?? [])
        .filter((required) => !ownCommands.has(required))
        .every((required) => found.has(required))
      if (!requiredSatisfied) {
        verifiedByAgent.set(id, false)
        return
      }
      const defaultCommands = own
        .filter(
          (entry) =>
            found.has(entry.cmd) &&
            (entry.requiredCommands ?? []).every((required) => found.has(required))
        )
        .map((entry) => entry.cmd)
      const verified = await verifyDetectedAgentExecutable({
        agent: id,
        defaultCommands,
        ...(commandOverride ? { commandOverride } : {}),
        context
      })
      verifiedByAgent.set(id, verified)
    })
  )

  if (verifiedByAgent.size === 0) {
    return detected
  }
  const filtered = detected.filter((id) => verifiedByAgent.get(id) !== false)
  for (const [id, verified] of verifiedByAgent) {
    if (verified && !filtered.includes(id)) {
      filtered.push(id)
    }
  }
  return filtered
}

export async function detectInstalledAgentsWithShellPathHydration(
  context?: PreflightRuntimeContext,
  options?: InstalledAgentDetectionOptions
): Promise<TuiAgent[]> {
  await hydrateShellPathForAgentDetection(context)
  return detectInstalledAgents(context, options)
}
