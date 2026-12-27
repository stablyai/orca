import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { formatAgentTypeLabel } from '../../../../shared/agent-status/presentation/agent-type-label'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { buildAgentCatalogEntries } from './agent-catalog-entries'
import { customAcpAgentLabel } from './custom-acp-agent-labels'
import { translate } from '@/i18n/i18n'
import {
  isCustomAcpAgentId,
  type CustomAcpAgentId
} from '#shared/agent-launch/custom-acp/custom-acp-agent'

export type AgentCatalogEntry = {
  id: TuiAgent
  label: string
  /** Default command shown in Settings; an override equal to it is not saved. */
  cmd: string
  /** Text agent pickers match instead of `cmd`, so its flags never match a typed query. */
  searchCmd?: string
  searchAliases?: readonly string[]
  /** Direct or bundled image URL for agents whose project identity is not represented by a favicon service. */
  iconUrl?: string
  /** Domain for Google's favicon service — used for agents without an SVG icon. */
  faviconDomain?: string
  /** Homepage/install docs URL, sourced from the README agent badge list. */
  homepageUrl: string
}

export const getAgentCatalog = createLocalizedCatalog(buildAgentCatalogEntries)

// Why: tests and a few legacy call sites still import a catalog snapshot.
export const AGENT_CATALOG: AgentCatalogEntry[] = getAgentCatalog()

export function getAgentLabel(agent: TerminalAgent | CustomAcpAgentId): string {
  if (isCustomAcpAgentId(agent)) {
    return customAcpAgentLabelOrFallback(agent)
  }
  return getAgentCatalog().find((entry) => entry.id === agent)?.label ?? formatAgentTypeLabel(agent)
}

/** A custom agent's name, or a generic one before any host has named it. */
export function customAcpAgentLabelOrFallback(agent: string): string {
  return customAcpAgentLabel(agent) ?? translate('agentCatalog.customAcpAgent', 'Custom ACP agent')
}
