import type React from 'react'
import { useSyncExternalStore } from 'react'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { recomputeOn } from '@/lib/recompute-on'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { AgentIcon } from './AgentIcon'
import { AgentLetterIcon } from './agent-icon-glyphs'
import { agentTypeToIconAgent } from '#shared/agent-status/presentation/agent-type-icon-agent'
import {
  customAgentLabelsVersion,
  isRegisteredCustomAgentId,
  subscribeCustomAgentLabels
} from '#shared/agent-status/presentation/custom-agent-label-registry'
import {
  readHostStructuredAgents,
  readRegisteredAgentIcon
} from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'

/** Status-row icon: known and configured custom agents get their brand icon, any other OSC 7501 program its first letter. */
export function AgentTypeIcon({
  agentType,
  executionHostId,
  size = 14,
  className,
  monochrome = false
}: {
  agentType: AgentType | null | undefined
  executionHostId?: string
  size?: number
  className?: string
  monochrome?: boolean
}): React.JSX.Element {
  const labelsVersion = useSyncExternalStore(subscribeCustomAgentLabels, customAgentLabelsVersion)
  const { revision, statuses } = useHostAgentCatalogRevision(executionHostId)
  const isLocalCustomConfig = useAppStoreKey('settings', (settings) => {
    if (!agentType || parseExecutionHostId(executionHostId)?.kind !== 'local') {
      return false
    }
    return Boolean(
      settings?.customAcpAgents?.some((entry) => entry.id === agentType) ||
      settings?.customCliAgents?.some((entry) => entry.id === agentType)
    )
  })
  const iconAgent = agentTypeToIconAgent(agentType)
  if (iconAgent) {
    return (
      <AgentIcon
        agent={iconAgent}
        executionHostId={executionHostId}
        monochrome={monochrome}
        size={size}
        className={className}
      />
    )
  }
  // Why: keep "?" for not-yet-identified agents rather than a letter for "unknown".
  if (!agentType || agentType === 'unknown') {
    return <AgentIcon agent={null} size={size} className={className} />
  }
  const hasCustomAgent = recomputeOn(
    [labelsVersion, revision, agentType, executionHostId, statuses, isLocalCustomConfig],
    () => {
      if (executionHostId !== undefined) {
        if (isLocalCustomConfig) {
          return true
        }
        return (
          readHostStructuredAgents(executionHostId, statuses)?.some(
            (row) => row.agent === agentType
          ) === true
        )
      }
      return isRegisteredCustomAgentId(agentType) || readRegisteredAgentIcon(agentType) !== null
    }
  )
  if (hasCustomAgent) {
    return (
      <AgentIcon
        agent={agentType}
        executionHostId={executionHostId}
        monochrome={monochrome}
        size={size}
        className={className}
      />
    )
  }
  return <AgentLetterIcon letter={programLetter(agentType)} size={size} className={className} />
}

/** OSC 7501 app ids may lead with `_.+-`; the first letter or digit is the readable one. */
function programLetter(program: string): string {
  return program.match(/[A-Za-z0-9]/)?.[0]?.toUpperCase() ?? '?'
}
