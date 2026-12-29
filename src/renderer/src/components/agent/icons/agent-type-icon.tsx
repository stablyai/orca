import type React from 'react'
import { useSyncExternalStore } from 'react'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { recomputeOn } from '@/lib/recompute-on'
import { AgentIcon } from './AgentIcon'
import { AgentLetterIcon } from './agent-icon-glyphs'
import { agentTypeToIconAgent } from '../../../../../shared/agent-status/presentation/agent-type-icon-agent'
import {
  customAgentLabelsVersion,
  isRegisteredCustomAgentId,
  subscribeCustomAgentLabels
} from '#shared/agent-status/presentation/custom-agent-label-registry'
import {
  hostStructuredAgentsVersion,
  readRegisteredAgentIcon,
  subscribeHostStructuredAgents
} from '@/runtime/native-chat/agent-catalogs/host-structured-agents'

/** Status-row icon: known and configured custom agents get their brand icon, any other OSC 7501 program its first letter. */
export function AgentTypeIcon({
  agentType,
  size = 14,
  className,
  monochrome = false
}: {
  agentType: AgentType | null | undefined
  size?: number
  className?: string
  monochrome?: boolean
}): React.JSX.Element {
  const labelsVersion = useSyncExternalStore(subscribeCustomAgentLabels, customAgentLabelsVersion)
  const hostVersion = useSyncExternalStore(
    subscribeHostStructuredAgents,
    hostStructuredAgentsVersion
  )
  const iconAgent = agentTypeToIconAgent(agentType)
  if (iconAgent) {
    return <AgentIcon agent={iconAgent} monochrome={monochrome} size={size} className={className} />
  }
  // Why: keep "?" for not-yet-identified agents rather than a letter for "unknown".
  if (!agentType || agentType === 'unknown') {
    return <AgentIcon agent={null} size={size} className={className} />
  }
  const hasCustomAgent = recomputeOn(
    [labelsVersion, hostVersion, agentType],
    () => isRegisteredCustomAgentId(agentType) || readRegisteredAgentIcon(agentType) !== null
  )
  if (hasCustomAgent) {
    return <AgentIcon agent={agentType} monochrome={monochrome} size={size} className={className} />
  }
  return <AgentLetterIcon letter={programLetter(agentType)} size={size} className={className} />
}

/** OSC 7501 app ids may lead with `_.+-`; the first letter or digit is the readable one. */
function programLetter(program: string): string {
  return program.match(/[A-Za-z0-9]/)?.[0]?.toUpperCase() ?? '?'
}
