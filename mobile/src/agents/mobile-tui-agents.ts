import type { TuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent-config'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { TUI_AGENT_FAVICON_DOMAINS } from '../../../src/shared/agent-launch/catalog/tui-agent-favicon-domains'
import type { AgentType } from '../../../src/shared/agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '../../../src/shared/agent-status/presentation/agent-type-label'
import { resolveCustomAgentLabel } from '../../../src/shared/agent-status/presentation/custom-agent-label-registry'
import { isTuiAgentEnabled } from '../../../src/shared/agent-launch/catalog/tui-agent-selection'
import { mobileAgentHostKey } from './mobile-agent-host-context'
import { resolveMobileRegisteredAgentName } from './registered-agent-marks'

// Reuse the shared registry; Metro cannot load renderer ?url icons, so the phone draws favicons.

const MOBILE_TUI_AGENT_LABELS: Record<TuiAgent, string> = TUI_AGENT_DISPLAY_NAMES

// Status-only aliases mirrored from shared agent-type-label so scoped misses never read the global custom registry.
const STATUS_ONLY_AGENT_LABELS: Record<string, string> = {
  qodercli: 'Qoder CLI',
  qoderclicn: 'Qoder CLI China',
  dsb: 'DeepSeek Build'
}

const SLUG_AGENT_PATTERN = /^[a-z][a-z0-9_-]*$/
const UPPERCASE_TOKENS = new Set(['acp', 'ai', 'cli', 'glm', 'mcp', 'sdk'])

function humanizeMobileAgentSlug(slug: string): string {
  const stripped = slug.startsWith('custom-') ? slug.slice('custom-'.length) : slug
  if (!stripped) {
    return 'Agent'
  }
  if (isTuiAgent(stripped)) {
    return MOBILE_TUI_AGENT_LABELS[stripped]
  }
  if (Object.hasOwn(STATUS_ONLY_AGENT_LABELS, stripped)) {
    return STATUS_ONLY_AGENT_LABELS[stripped]!
  }
  return stripped
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) =>
      UPPERCASE_TOKENS.has(part) ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)
    )
    .join(' ')
}

// Desktop draws these agents with built-in icons; the phone has only favicons for them.
export const MOBILE_TUI_AGENT_FAVICON_DOMAINS: Partial<Record<TuiAgent, string>> = {
  ...TUI_AGENT_FAVICON_DOMAINS,
  openclaude: 'openclaude.gitlawb.com',
  copilot: 'github.com',
  opencode: 'opencode.ai',
  dsh: 'deepseek.com',
  omp: 'omp.sh',
  kilo: 'kilo.ai',
  droid: 'factory.ai'
}

/** An agent this build doesn't know reads by the name its computer gave, else by its id. */
export function mobileTuiAgentLabel(agent: string, hostId?: string | null): string {
  if (isTuiAgent(agent)) {
    return MOBILE_TUI_AGENT_LABELS[agent]
  }
  const scope = mobileAgentHostKey(hostId)
  if (scope !== undefined) {
    return resolveMobileRegisteredAgentName(agent, scope) ?? agent
  }
  return resolveMobileRegisteredAgentName(agent) ?? resolveCustomAgentLabel(agent) ?? agent
}

/** Formats an agent type using the host's own custom agent display name when scoped. */
export function formatMobileAgentTypeLabel(
  agentType: AgentType | null | undefined,
  hostId?: string | null,
  fallbackLabel = 'Agent'
): string {
  if (!agentType || agentType === 'unknown') {
    return fallbackLabel
  }
  if (isTuiAgent(agentType)) {
    return MOBILE_TUI_AGENT_LABELS[agentType]
  }
  if (Object.hasOwn(STATUS_ONLY_AGENT_LABELS, agentType)) {
    return STATUS_ONLY_AGENT_LABELS[agentType]!
  }
  const scope = mobileAgentHostKey(hostId)
  if (scope !== undefined) {
    const customLabel = resolveMobileRegisteredAgentName(agentType, scope)
    if (customLabel) {
      return customLabel
    }
    return SLUG_AGENT_PATTERN.test(agentType) ? humanizeMobileAgentSlug(agentType) : agentType
  }
  return (
    resolveMobileRegisteredAgentName(agentType) ?? formatAgentTypeLabel(agentType, fallbackLabel)
  )
}

function asDisabledList(disabled: unknown): Iterable<unknown> | null {
  return Array.isArray(disabled) ? disabled : null
}

export function isMobileTuiAgentEnabled(agent: TuiAgent, disabled?: unknown): boolean {
  return isTuiAgentEnabled(agent, asDisabledList(disabled))
}
