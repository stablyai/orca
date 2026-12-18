import { managedAgentPolicy } from '../../../../shared/orca-profiles/managed-device-policy'
import { getRepoRoutingConnectionId } from '../../../../shared/execution-host/execution-host'
import { createHash } from 'node:crypto'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { SleepingAgentLaunchConfig } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { ClaudeAgentTeamsMode } from '../../../../shared/agent-launch/startup/claude-agent-teams-tmux-compat'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import {
  executionRuntimePlatform,
  remoteExecutionPlatform
} from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import {
  getTuiAgentLaunchCommand,
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { recognizeAgentLaunchCommand } from '../../../../shared/agent-launch/startup/agent-command-line-intent'
import type { AgentLaunchRuntime } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { detectInstalledAgentsWithShellPathHydration } from '../../../preflight/installed-agent-detection'
import type { TerminalCreateOptions } from './terminal-create-options'

export function assertManagedTerminalOptions(
  plannedAgent: TuiAgent | null,
  opts: TerminalCreateOptions
): void {
  if (
    managedAgentPolicy &&
    (plannedAgent || opts.launchAgent) &&
    (opts.accountEnv || (plannedAgent && opts.shellOverride))
  ) {
    throw new Error('Managed agents cannot use caller-supplied environment or shell overrides.')
  }
}

export async function requireManagedTerminalAgent(
  agent: TuiAgent,
  runtime: AgentLaunchRuntime | Error
): Promise<void> {
  if (!managedAgentPolicy) {
    return
  }
  if (runtime instanceof Error) {
    throw runtime
  }
  const installed = await detectInstalledAgentsWithShellPathHydration(
    {
      wslDistro: runtime.pty.terminalWindowsWslDistro,
      wslDefault: process.platform === 'win32' && runtime.platform === 'linux'
    },
    { onlyTuiAgent: agent }
  )
  if (!installed.includes(agent)) {
    throw new Error('Selected agent is not installed on this host.')
  }
}

export function mergeTerminalEnvDeletionKeys(
  first: readonly string[] | undefined,
  second: readonly string[] | undefined
): string[] | undefined {
  const merged = [...new Set([...(first ?? []), ...(second ?? [])])]
  return merged.length > 0 ? merged : undefined
}

export function isAgentSessionOperationOutcomeUnknown(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'agentSessionOperationOutcome' in error &&
    error.agentSessionOperationOutcome === 'unknown'
  )
}

export function deterministicAgentSessionUuid(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex').slice(0, 32).split('')
  hex[12] = '4'
  hex[16] = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)
  const value = hex.join('')
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

export function copySleepingAgentLaunchConfig(
  config: SleepingAgentLaunchConfig
): SleepingAgentLaunchConfig {
  return {
    ...(config.agentCommand ? { agentCommand: config.agentCommand } : {}),
    agentArgs: config.agentArgs,
    agentEnv: { ...config.agentEnv },
    ...(config.ompResumeFilePath ? { ompResumeFilePath: config.ompResumeFilePath } : {}),
    ...(config.forkParentSessionId ? { forkParentSessionId: config.forkParentSessionId } : {})
  }
}

export function normalizeAgentLaunchCommandForMatch(command: string): string {
  return command.trim().replace(/\s+/g, ' ')
}

export function resolveBareAgentLaunchCommand(args: {
  command: string | undefined
  settings: {
    agentCmdOverrides?: Partial<Record<TuiAgent, string>> | null
    disabledTuiAgents?: Iterable<unknown> | null
  }
  platform: NodeJS.Platform
  isRemote: boolean
}): TuiAgent | null {
  const command = args.command ? normalizeAgentLaunchCommandForMatch(args.command) : ''
  if (!command) {
    return null
  }

  const cmdOverrides = args.settings.agentCmdOverrides ?? {}
  for (const agent of Object.keys(TUI_AGENT_CONFIG) as TuiAgent[]) {
    if (!isTuiAgentEnabled(agent, args.settings.disabledTuiAgents)) {
      continue
    }
    const override = cmdOverrides[agent]?.trim()
    const defaultLaunchCommand = getTuiAgentLaunchCommand(TUI_AGENT_CONFIG[agent], args.platform, {
      isRemote: args.isRemote
    })
    const launchCommands = override ? [defaultLaunchCommand, override] : [defaultLaunchCommand]
    if (
      launchCommands.some((candidate) => command === normalizeAgentLaunchCommandForMatch(candidate))
    ) {
      return agent
    }
  }

  return null
}

/** Why: flags keep `omp --model x` unmanaged, but the pane is still omp's for tui-idle and identity. */
export function resolveLaunchCommandPaneAgent(command: string | null | undefined): TuiAgent | null {
  const recognized = recognizeAgentLaunchCommand(command)
  return recognized && isTuiAgent(recognized.agent) ? recognized.agent : null
}

/** The agent a fresh launch's command starts; a command override keeps the planned agent. No command starts none. */
export function resolveLaunchedAgent(
  command: string | null | undefined,
  plannedAgent: unknown
): TuiAgent | null {
  if (!command) {
    return null
  }
  const recognized = resolveLaunchCommandPaneAgent(command)
  // A known agent run headless (`claude --print`) has no composer; only an unrecognized override keeps the plan.
  if (recognized || recognizeAgentLaunchCommand(command, { includeHeadlessOneShot: true })) {
    return recognized
  }
  return isTuiAgent(plannedAgent) ? plannedAgent : null
}

export function inferCapturedClaudeAgentTeamsMode(
  launchConfig: SleepingAgentLaunchConfig | undefined,
  command: string | undefined,
  currentMode: ClaudeAgentTeamsMode | undefined
): ClaudeAgentTeamsMode | undefined {
  const capturedCommand = launchConfig?.agentCommand?.trim() || command?.trim() || ''
  const capturedArgs = launchConfig?.agentArgs?.trim() ?? ''
  const capturedLaunch = `${capturedCommand} ${capturedArgs}`.trim()
  if (/(^|\s)--teammate-mode(?:=|\s+)auto(?:\s|$)/.test(capturedLaunch)) {
    return 'native-panes-shim'
  }
  if (/(^|\s)--teammate-mode(?:=|\s+)in-process(?:\s|$)/.test(capturedLaunch)) {
    return 'in-process'
  }
  if (launchConfig && /(^|\s)--resume(?:\s|=|$)/.test(command?.trim() ?? '')) {
    return 'off'
  }
  return currentMode
}

export function getAgentLaunchPlatformForRepo(
  repo: Pick<Repo, 'connectionId' | 'executionHostId' | 'path'>,
  projectRuntime?: ProjectExecutionRuntimeResolution
): NodeJS.Platform {
  return getRepoRoutingConnectionId(repo)
    ? remoteExecutionPlatform(repo.path)
    : executionRuntimePlatform(projectRuntime, undefined, process.platform)
}
