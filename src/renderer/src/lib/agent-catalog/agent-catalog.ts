import '@/components/status-bar/accounts/provider-icons'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { formatAgentTypeLabel } from '../../../../shared/agent-status/presentation/agent-type-label'
import '../../components/agent/icons/agent-icon-glyphs'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import '../../components/agent/icons/agent-favicon-assets'
import { buildAgentCatalogEntries } from './agent-catalog-entries'
import { useMemo } from 'react'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import {
  customAcpAgentName,
  subscribeCustomAcpAgentName
} from '../../../../shared/agent-launch/catalog/custom-acp-agent-name'

export type AgentCatalogEntry = {
  id: TuiAgent
  label: string
  /** Default CLI binary name used for PATH detection. */
  cmd: string
  searchAliases?: readonly string[]
  /** Direct or bundled image URL for agents whose project identity is not represented by a favicon service. */
  iconUrl?: string
  /** Domain for Google's favicon service — used for agents without an SVG icon. */
  faviconDomain?: string
  /** Homepage/install docs URL, sourced from the README agent badge list. */
  homepageUrl: string
}

const getLocalizedAgentCatalog = createLocalizedCatalog(buildAgentCatalogEntries)
let named: { base: AgentCatalogEntry[]; name: string; entries: AgentCatalogEntry[] } | null = null

/** The catalog, with the Custom ACP agent under its current name; stable until either changes. */
export function getAgentCatalog(): AgentCatalogEntry[] {
  const base = getLocalizedAgentCatalog()
  const name = customAcpAgentName()
  if (!name) {
    return base
  }
  if (named?.base !== base || named.name !== name) {
    const entries = base.map((entry) =>
      entry.id === 'custom-acp' ? { ...entry, label: name } : entry
    )
    named = { base, name, entries }
  }
  return named.entries
}

// Why: tests and a few legacy call sites still import a catalog snapshot.
export const AGENT_CATALOG: AgentCatalogEntry[] = getAgentCatalog()

export function getAgentLabel(agent: TerminalAgent): string {
  return getAgentCatalog().find((entry) => entry.id === agent)?.label ?? formatAgentTypeLabel(agent)
}

/** `value` with the custom agent's current name, renewed on a rename, for caches keyed on labels. */
export function useCustomAcpAgentKeyed<T>(value: T): readonly [T, string | null] {
  const name = useAppViewExternalStore(subscribeCustomAcpAgentName, customAcpAgentName)
  return useMemo(() => [value, name] as const, [value, name])
}
