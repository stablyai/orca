import { customAcpAgentIcon, type CustomAcpAgentIcon } from '#shared/acp/custom-acp-agent-icon'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { CustomCliAgentConfig } from '#shared/agent-launch/custom-cli-agents'
import type { CustomCliAgentRowInput } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { isRegisteredCustomAgentId } from '#shared/agent-status/presentation/custom-agent-label-registry'
import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'
import { readHostCustomCliAgent } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import {
  readHostStructuredAgents,
  readRegisteredAgentDisplayName,
  readRegisteredAgentIcon,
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

export function customCliAgentIdentity(config: CustomCliAgentConfig): CustomCliAgentRowInput {
  return { agent: config.id, displayName: config.name, icon: customAcpAgentIcon(config) }
}

export function getAgentLabel(
  agent: string,
  executionHostId?: string,
  statuses?: HostStructuredAgentsStatuses
): string {
  const catalogLabel = getAgentCatalog().find((entry) => entry.id === agent)?.label
  if (catalogLabel) {
    return catalogLabel
  }
  const parsedHost =
    executionHostId === undefined ? null : parseRoutableExecutionHostId(executionHostId)
  const allowsLocalAcpSettings = executionHostId === undefined || parsedHost?.kind === 'local'
  const allowsLocalCliSettings = allowsLocalAcpSettings || parsedHost?.kind === 'ssh'
  if (allowsLocalAcpSettings || allowsLocalCliSettings) {
    const settings = useAppStore.getState().settings
    const configuredLabel =
      (allowsLocalAcpSettings
        ? settings?.customAcpAgents?.find((entry) => entry.id === agent)?.name?.trim()
        : undefined) ||
      (allowsLocalCliSettings
        ? settings?.customCliAgents?.find((entry) => entry.id === agent)?.name?.trim()
        : undefined)
    if (configuredLabel) {
      return configuredLabel
    }
  }
  const resolvedStatuses =
    executionHostId !== undefined ? (statuses ?? readRuntimeStatuses()) : undefined
  const registeredLabel = readRegisteredAgentDisplayName(agent, executionHostId, resolvedStatuses)
  if (registeredLabel) {
    return registeredLabel
  }
  if (parsedHost?.kind === 'runtime') {
    const hasStructuredAgent =
      readHostStructuredAgents(executionHostId!, resolvedStatuses)?.some(
        (row) => row.agent === agent
      ) === true
    if (!hasStructuredAgent) {
      const pairedCustomCliLabel = readHostCustomCliAgent(
        agent,
        executionHostId!,
        resolvedStatuses
      )?.name?.trim()
      if (pairedCustomCliLabel) {
        return pairedCustomCliLabel
      }
    }
  }
  return formatAgentTypeLabel(
    agent,
    undefined,
    executionHostId !== undefined ? { ignoreCustomRegistry: true } : undefined
  )
}

export function hasHostCustomAgent(
  agent: string,
  executionHostId?: string,
  statuses?: HostStructuredAgentsStatuses
): boolean {
  const parsedHost =
    executionHostId === undefined ? null : parseRoutableExecutionHostId(executionHostId)
  if (executionHostId !== undefined && !parsedHost) {
    return false
  }
  const allowsLocalAcp = executionHostId === undefined || parsedHost?.kind === 'local'
  const allowsLocalCli = allowsLocalAcp || parsedHost?.kind === 'ssh'
  if (allowsLocalAcp || allowsLocalCli) {
    const settings = useAppStore.getState().settings
    if (
      (allowsLocalAcp && settings?.customAcpAgents?.some((entry) => entry.id === agent)) ||
      (allowsLocalCli && settings?.customCliAgents?.some((entry) => entry.id === agent))
    ) {
      return true
    }
  }
  if (executionHostId !== undefined) {
    const resolvedStatuses = statuses ?? readRuntimeStatuses()
    if (
      readHostStructuredAgents(executionHostId, resolvedStatuses)?.some(
        (row) => row.agent === agent
      ) === true
    ) {
      return true
    }
    return (
      parsedHost?.kind === 'runtime' &&
      readHostCustomCliAgent(agent, executionHostId, resolvedStatuses) !== undefined
    )
  }
  return isRegisteredCustomAgentId(agent) || readRegisteredAgentIcon(agent) !== null
}

export function resolveHostCustomAgentIcon(
  agent: string,
  executionHostId?: string,
  statuses?: HostStructuredAgentsStatuses
): CustomAcpAgentIcon | null {
  const parsedHost =
    executionHostId === undefined ? null : parseRoutableExecutionHostId(executionHostId)
  if (executionHostId !== undefined && !parsedHost) {
    return null
  }
  const allowsLocalAcp = executionHostId === undefined || parsedHost?.kind === 'local'
  const allowsLocalCli = allowsLocalAcp || parsedHost?.kind === 'ssh'
  if (allowsLocalAcp || allowsLocalCli) {
    const settings = useAppStore.getState().settings
    const desktopConfig =
      (allowsLocalAcp
        ? settings?.customAcpAgents?.find((entry) => entry.id === agent)
        : undefined) ??
      (allowsLocalCli ? settings?.customCliAgents?.find((entry) => entry.id === agent) : undefined)
    if (desktopConfig) {
      return customAcpAgentIcon(desktopConfig)
    }
  }
  const resolvedStatuses =
    executionHostId !== undefined ? (statuses ?? readRuntimeStatuses()) : undefined
  if (
    executionHostId !== undefined &&
    readHostStructuredAgents(executionHostId, resolvedStatuses)?.some(
      (row) => row.agent === agent
    ) === true
  ) {
    return readRegisteredAgentIcon(agent, executionHostId, resolvedStatuses)
  }
  if (parsedHost?.kind === 'runtime') {
    const pairedCustomCli = readHostCustomCliAgent(agent, executionHostId!, resolvedStatuses)
    if (pairedCustomCli) {
      return customAcpAgentIcon(pairedCustomCli)
    }
  }
  return readRegisteredAgentIcon(agent, executionHostId, resolvedStatuses)
}
