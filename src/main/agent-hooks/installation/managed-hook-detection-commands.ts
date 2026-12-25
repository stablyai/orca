import { unwrapAgentCommandSlice } from '../../../shared/agent-launch/startup/agent-command-setup-prefix'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  extractExecutableToken,
  isSafeOverrideExecutableToken
} from '../../../shared/agent-launch/installation/managed-agent-command-token'
import { MANAGED_AGENT_HOOK_TARGETS } from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import { normalizeDisabledTuiAgents } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { TuiAgentDetectionCommand } from '../../../shared/agent-launch/catalog/tui-agent-detection-commands'
import { parseClaudeCliVersionOutput } from '../../claude/cli-capabilities/claude-hook-event-versions'

export type ManagedHookDetectionSettings = Partial<
  Pick<
    GlobalSettings,
    | 'agentCmdOverrides'
    | 'agentDefaultEnv'
    | 'disabledTuiAgents'
    | 'agentStatusHooksEnabled'
    | 'agentHookAdmission'
    | 'claudeSubagentNavigationEnabled'
  >
> | null

export function managedHookOverrideToken(
  settings: Partial<Pick<GlobalSettings, 'agentCmdOverrides'>> | null | undefined,
  agent: TuiAgent,
  platform: NodeJS.Platform
): string | null {
  const command = settings?.agentCmdOverrides?.[agent]
  if (agent === 'polytoken' && command && platform !== 'win32') {
    const input = command.trim()
    const { start, end } = unwrapAgentCommandSlice(input, 'posix')
    return extractExecutableToken(input.slice(start, end), { platform })
  }
  return extractExecutableToken(command, { platform })
}

export function buildManagedHookDetectionCommands(
  settings: ManagedHookDetectionSettings,
  platform: NodeJS.Platform
): TuiAgentDetectionCommand[] {
  const disabled = new Set(normalizeDisabledTuiAgents(settings?.disabledTuiAgents))
  return MANAGED_AGENT_HOOK_TARGETS.filter((target) => !disabled.has(target.tuiAgent)).flatMap(
    (target) => {
      const commands = new Set(target.executableCandidates)
      const override = managedHookOverrideToken(settings, target.tuiAgent, platform)
      if (override && isSafeOverrideExecutableToken(override)) {
        commands.add(override)
      }
      return [...commands].map((cmd) => ({
        id: target.tuiAgent,
        cmd,
        ...(target.agent === 'claude' ? { reportVersion: true as const } : {})
      }))
    }
  )
}

export function detectedManagedHookAgents(values: unknown): AgentHookTarget[] {
  if (!Array.isArray(values)) {
    return []
  }
  const detected = new Set(values.filter((value): value is string => typeof value === 'string'))
  return MANAGED_AGENT_HOOK_TARGETS.filter((target) => detected.has(target.tuiAgent)).map(
    (target) => target.agent
  )
}

export function readManagedHookDetectionResult(value: unknown): {
  agents: AgentHookTarget[]
  claudeVersion: string | null
  polytokenConfigDir?: string
} {
  if (value === null || typeof value !== 'object') {
    return { agents: [], claudeVersion: null }
  }
  const agents = detectedManagedHookAgents('agents' in value ? value.agents : null)
  const versions = 'versions' in value ? value.versions : null
  const rawClaudeVersion =
    versions !== null && typeof versions === 'object' && 'claude' in versions
      ? versions.claude
      : null
  return {
    agents,
    ...('polytokenConfigDir' in value && typeof value.polytokenConfigDir === 'string'
      ? { polytokenConfigDir: value.polytokenConfigDir }
      : {}),
    claudeVersion: parseClaudeCliVersionOutput(
      typeof rawClaudeVersion === 'string' ? rawClaudeVersion : null
    )
  }
}
