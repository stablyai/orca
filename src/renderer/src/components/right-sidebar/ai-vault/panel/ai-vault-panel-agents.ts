import { useMemo } from 'react'

/** Combines configured agents with custom ACP agents found in scanned history/search hits. */
export function useResolvedAiVaultAgents<TAgent extends string>({
  availableAgents,
  resolverSessions,
  agents,
  disabledAgents,
  initialAgents
}: {
  availableAgents: readonly TAgent[]
  resolverSessions: readonly { agent: TAgent }[]
  agents: readonly TAgent[]
  disabledAgents: readonly TAgent[]
  initialAgents: readonly TAgent[] | undefined
}): { allAvailableAgents: TAgent[]; effectiveAgents: TAgent[] } {
  const allAvailableAgents = useMemo(() => {
    const seen = new Set(availableAgents)
    const extra: TAgent[] = []
    for (const session of resolverSessions) {
      if (!seen.has(session.agent)) {
        seen.add(session.agent)
        extra.push(session.agent)
      }
    }
    return extra.length > 0 ? [...availableAgents, ...extra] : [...availableAgents]
  }, [availableAgents, resolverSessions])
  const effectiveAgents = useMemo(() => {
    if (allAvailableAgents.length === availableAgents.length) {
      return [...agents]
    }
    const disabled = new Set(disabledAgents)
    const allowed = new Set(agents)
    const extras = allAvailableAgents.filter(
      (agent) => !allowed.has(agent) && !disabled.has(agent) && !initialAgents
    )
    return extras.length > 0 ? [...agents, ...extras] : [...agents]
  }, [allAvailableAgents, availableAgents.length, agents, disabledAgents, initialAgents])
  return { allAvailableAgents, effectiveAgents }
}

/** Resolves the effective search agent filter and whether all discovered agents are selected. */
export function useAiVaultSearchFilter<TAgent extends string>(
  availableAgents: readonly TAgent[],
  history: readonly { agent: TAgent }[],
  agents: readonly TAgent[],
  disabledAgents: readonly TAgent[],
  initialAgents: readonly TAgent[] | undefined,
  allAgentsSelected: boolean
): { agents: TAgent[]; allAgentsSelected: boolean } {
  const { allAvailableAgents, effectiveAgents } = useResolvedAiVaultAgents({
    availableAgents,
    resolverSessions: history,
    agents,
    disabledAgents,
    initialAgents
  })
  return useMemo(
    () => ({
      agents: effectiveAgents,
      allAgentsSelected:
        !initialAgents &&
        allAgentsSelected &&
        allAvailableAgents.every((agent) => effectiveAgents.includes(agent))
    }),
    [initialAgents, allAgentsSelected, allAvailableAgents, effectiveAgents]
  )
}
