import { useMemo } from 'react'
import type { Repo } from '../../../../shared/repository/repo-types'
import { agentsByComputer } from './quibo-computer-agents'
import { useQuiboAgentScope } from './use-quibo-agent-scope'
import { useQuiboAutomationsReading, useQuiboOrgAutomations } from './use-quibo-org-automations'
import type { QuiboShellState } from './use-quibo-shell-state'

type Scope = Parameters<typeof useQuiboAgentScope>

/** Sessions and automations sorted out by organisation, and its agents on each computer. */
export function useQuiboOrgWork(
  state: QuiboShellState,
  repos: readonly Repo[],
  unplacedTabs: Scope[1],
  cloudSessions: Scope[2],
  cardTitles: Scope[3]
) {
  const reading = useQuiboAutomationsReading(state)
  const { ownerOf, ...sessions } = useQuiboAgentScope(
    state,
    unplacedTabs,
    cloudSessions,
    cardTitles,
    reading.key
  )
  const automations = useQuiboOrgAutomations(reading, repos, ownerOf)
  const { sessionTabs } = sessions
  const ownTabs = useMemo(() => sessionTabs.filter(({ owner }) => owner === 'org'), [sessionTabs])
  const { fleet, activeOrg } = state
  const computerAgents = useMemo(
    () => agentsByComputer(fleet, activeOrg, ownTabs),
    [fleet, activeOrg, ownTabs]
  )
  return { ...sessions, ownTabs, automations, computerAgents }
}
