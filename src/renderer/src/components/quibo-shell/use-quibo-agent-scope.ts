import { useMemo } from 'react'
import {
  agentOwner,
  type QuiboAgentOwner,
  type QuiboAgentWork,
  type QuiboOrgReading,
  type QuiboOwnerSources
} from './quibo-agent-owner'
import type { QuiboSessionTab } from './QuiboAgentsView'
import { pipelineComputers } from './quibo-pipeline-computers'
import type { QuiboComputerCloudSession } from './quibo-ticket-workers'
import type { QuiboCloudSessionsByComputer } from './use-quibo-cloud-sessions'
import type { QuiboUnplacedSessionTab } from './use-quibo-computer-sessions'
import { useQuiboOtherOrgs } from './use-quibo-other-orgs'
import type { QuiboShellState } from './use-quibo-shell-state'

type ScopeState = Pick<QuiboShellState, 'activeComputer' | 'activeOrg' | 'snapshot' | 'fleet'>

function ownerReader(
  { activeComputer, activeOrg, snapshot, fleet }: ScopeState,
  {
    inScope,
    others,
    cardTitles
  }: Pick<QuiboOwnerSources, 'others' | 'cardTitles'> & { inScope: ScopeState['fleet'] }
): (work: QuiboAgentWork) => QuiboAgentOwner {
  if (!activeOrg) {
    return () => 'org'
  }
  const sources: QuiboOwnerSources = {
    ours: pipelineComputers({ activeComputer, activeOrg, snapshot, fleet }).flatMap((reading) =>
      reading.snapshot ? [{ computerId: reading.computer.id, snapshot: reading.snapshot }] : []
    ),
    others,
    cardTitles,
    onlyOrgByComputer: new Map(
      inScope.flatMap(({ computer, orgs }) =>
        orgs.length === 1 ? [[computer.id, orgs[0].name] as const] : []
      )
    )
  }
  return (work) => agentOwner(work, activeOrg.name, sources)
}

/** The computers' agents, each with whether it is the selected organisation's. */
export function useQuiboAgentScope(
  { activeComputer, activeOrg, snapshot, fleet }: ScopeState,
  unplacedTabs: readonly QuiboUnplacedSessionTab[],
  cloudSessions: QuiboCloudSessionsByComputer,
  cardTitles: readonly string[],
  /** Other work to place, such as automations: its ids. */
  otherWorkKey = ''
): {
  ownerOf: (work: QuiboAgentWork) => QuiboAgentOwner
  sessionTabs: readonly QuiboSessionTab[]
  cloudSessions: readonly QuiboComputerCloudSession[]
  otherOrgs: readonly QuiboOrgReading[]
} {
  const inScope = useMemo(
    () =>
      fleet.filter(
        ({ computer }) => activeComputer.isAllMachines || computer.id === activeComputer.id
      ),
    [fleet, activeComputer]
  )
  const cloud = useMemo(
    () =>
      inScope.flatMap(({ computer }) =>
        (cloudSessions[computer.id] ?? []).map((session) => ({ computer, session }))
      ),
    [inScope, cloudSessions]
  )
  const agentsKey = [
    ...unplacedTabs.map(({ id }) => id),
    ...cloud.map(({ session }) => session.id),
    ...(otherWorkKey ? [otherWorkKey] : [])
  ].join()
  const others = useQuiboOtherOrgs(inScope, activeOrg?.name ?? null, agentsKey)

  const ownerOf = useMemo(
    () =>
      ownerReader({ activeComputer, activeOrg, snapshot, fleet }, { inScope, others, cardTitles }),
    [activeComputer, activeOrg, snapshot, fleet, inScope, others, cardTitles]
  )

  const sessionTabs = useMemo(
    () => unplacedTabs.map(({ work, ...tab }) => ({ ...tab, owner: ownerOf(work) })),
    [unplacedTabs, ownerOf]
  )
  const placedCloud = useMemo(
    () =>
      cloud.map(({ computer, session }) => ({
        computer,
        session,
        owner: ownerOf({
          id: session.id,
          computerId: computer.id,
          path: session.projectPath,
          remoteUrl: session.repo ? `https://github.com/${session.repo}` : null,
          ticketId: session.ticket,
          ticketSlug: null
        })
      })),
    [cloud, ownerOf]
  )
  return { ownerOf, sessionTabs, cloudSessions: placedCloud, otherOrgs: others }
}
