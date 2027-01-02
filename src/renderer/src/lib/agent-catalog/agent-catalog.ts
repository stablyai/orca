import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import {
  readRegisteredAgentDisplayName,
  type HostStructuredAgentsStatuses
} from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStore } from '@/store/index'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { buildAgentCatalogEntries } from './agent-catalog-entries'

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

export function getAgentLabel(
  agent: string,
  executionHostId?: string,
  statuses?: HostStructuredAgentsStatuses
): string {
  const catalogLabel = getAgentCatalog().find((entry) => entry.id === agent)?.label
  if (catalogLabel) {
    return catalogLabel
  }
  const allowsLocalSettings =
    executionHostId === undefined || parseExecutionHostId(executionHostId)?.kind === 'local'
  if (allowsLocalSettings) {
    const settings = useAppStore.getState().settings
    const configuredLabel =
      settings?.customAcpAgents?.find((entry) => entry.id === agent)?.name?.trim() ||
      settings?.customCliAgents?.find((entry) => entry.id === agent)?.name?.trim()
    if (configuredLabel) {
      return configuredLabel
    }
  }
  const registeredLabel = readRegisteredAgentDisplayName(
    agent,
    executionHostId,
    executionHostId !== undefined ? (statuses ?? readRuntimeStatuses()) : undefined
  )
  if (registeredLabel) {
    return registeredLabel
  }
  return formatAgentTypeLabel(
    agent,
    undefined,
    executionHostId !== undefined ? { ignoreCustomRegistry: true } : undefined
  )
}
