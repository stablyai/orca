import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { listedAgentIds } from '../../../../src/shared/agent-launch/picker/agent-launch-picker-listing'
import { TUI_AGENT_DISPLAY_NAMES as MOBILE_TUI_AGENT_LABELS } from '../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import type { AgentSessionRegisteredAgent } from '#shared/agent-session/agent-discovery/agent-session-registered-agents'

export type MobileNewTabAgentSettings = {
  defaultTuiAgent?: TuiAgent | 'blank' | null
  disabledTuiAgents?: unknown
}

export type MobileNewTabAgentOption = {
  agent: string
  label: string
  /** True when defined dynamically by the user (e.g. a custom ACP agent) rather than built in. */
  custom?: true
  /** Optional HTTPS or SVG data URL advertised for custom agents. */
  iconUrl?: string
  /** True when `iconUrl` is a monochrome mark that should adapt to theme color. */
  iconMonochrome?: true
  /** The host can't run this agent as a chat. */
  cliOnly?: boolean
  /** This installation has no terminal launcher. */
  chatOnly?: boolean
  /** Whether a tap asks for a chat; absent leaves it to the host. */
  nativeChatDefault?: boolean
  /** CLI was picked, so the terminal opens as one even where this device shows chats. */
  terminalView?: boolean
}

function orderMobileNewTabAgents(
  defaultAgent: TuiAgent | 'blank' | null | undefined,
  detectedAgents: Iterable<unknown>,
  disabledAgents?: unknown
): TuiAgent[] {
  const enabledDetected = listedAgentIds({
    detected: detectedAgents,
    disabled: disabledAgents
  })

  if (defaultAgent && defaultAgent !== 'blank' && enabledDetected.includes(defaultAgent)) {
    return [defaultAgent, ...enabledDetected.filter((agent) => agent !== defaultAgent)]
  }
  return enabledDetected
}

export function buildMobileNewTabAgentOptions(
  settings: MobileNewTabAgentSettings | null | undefined,
  detectedAgentIds: Iterable<unknown> | null
): MobileNewTabAgentOption[] {
  if (!detectedAgentIds) {
    return []
  }
  return orderMobileNewTabAgents(
    settings?.defaultTuiAgent,
    detectedAgentIds,
    settings?.disabledTuiAgents
  ).map((agent) => ({
    agent,
    label: MOBILE_TUI_AGENT_LABELS[agent]
  }))
}

/** Ready custom ACP chat agents on the host, in host registration order. */
export function buildMobileCustomChatAgentOptions(
  availableChatAgents: readonly string[] | undefined,
  registeredAgents: readonly AgentSessionRegisteredAgent[] | undefined
): MobileNewTabAgentOption[] {
  if (!availableChatAgents?.length || !registeredAgents?.length) {
    return []
  }
  const available = new Set(availableChatAgents)
  const options: MobileNewTabAgentOption[] = []
  for (const row of registeredAgents) {
    if (!row.custom || isTuiAgent(row.agent) || !available.has(row.agent)) {
      continue
    }
    options.push({
      agent: row.agent,
      label: row.displayName ?? row.agent,
      custom: true,
      chatOnly: true,
      nativeChatDefault: true,
      ...(row.iconUrl ? { iconUrl: row.iconUrl } : {}),
      ...(row.iconUrl && row.iconMonochrome ? { iconMonochrome: true as const } : {})
    })
  }
  return options
}
