import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useAppStore } from '@/store/index'
import {
  readHostDetectedAgents,
  readThisComputerDetectedAgents,
  isWslHookRemovalUnavailable
} from '@/components/agent-hook-consent/agent-hook-consent-inventory'
import {
  isAgentHookDecisionInFlight,
  onAgentHookStatusesChanged,
  trackAgentHookDecision
} from '@/components/agent-hook-consent/agent-hook-status-events'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  isAgentHookInstallFailure,
  isAgentHookTarget,
  type AgentHookConsent
} from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-consent'

export type AgentHookDecision = 'granted' | 'declined'

/** What the Settings › Agents hook rows show and change: this computer, or one paired host. */
export type AgentHookRowsSource = {
  /** Null hides the rows: still loading, hooks off there, or a host too old to report them. */
  agents: readonly AgentHookTarget[] | null
  /** Agents whose config the statuses can see; an approved agent outside it gets hooks on its next start. */
  onDisk: readonly TuiAgent[] | null
  /** Local agents whose WSL settings the desktop cannot remove. */
  isWslRemovalUnavailable?: (agent: TuiAgent) => boolean
  consent: AgentHookConsent | undefined
  /** Null until the first read lands; an unknown status never offers an action. */
  statuses: AgentHookInstallStatus[] | null
  refresh: () => void
  /** The failure detail when installing failed, '' when it failed without one, else null. */
  decide: (agent: AgentHookTarget, decision: AgentHookDecision) => Promise<string | null>
}

export function installFailure(
  statuses: readonly AgentHookInstallStatus[],
  agent: AgentHookTarget,
  decision: AgentHookDecision
): string | null {
  const failed = statuses.find(
    (status) =>
      status.agent === agent &&
      (decision === 'granted' ? isAgentHookInstallFailure(status) : status.state === 'error')
  )
  return failed ? (failed.detail ?? '') : null
}

async function decideOnThisComputer(
  agent: AgentHookTarget,
  decision: AgentHookDecision
): Promise<string | null> {
  const state = useAppStore.getState()
  if (
    decision === 'declined' &&
    isWslHookRemovalUnavailable(state, agent, state.settings?.localWindowsRuntimeDefault)
  ) {
    return null
  }
  try {
    return installFailure(
      await trackAgentHookDecision([agent], () =>
        window.api.agentHookConsent.decide({ agents: [agent], decision })
      ),
      agent,
      decision
    )
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

type SetStatuses = Dispatch<SetStateAction<AgentHookInstallStatus[] | null>>

function readLocalStatuses(agentsKey: string, setStatuses: SetStatuses): void {
  const asked = agentsKey ? agentsKey.split(',') : []
  void window.api.agentHookConsent.statuses(asked).then(setStatuses, () => setStatuses(null))
}

function changedConsentAgents(previousKey: string, nextKey: string): string[] {
  const before: Record<string, unknown> = JSON.parse(previousKey)
  const after: Record<string, unknown> = JSON.parse(nextKey)
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (agent) => before[agent] !== after[agent]
  )
}

/** Re-reads only the shown agents in `changed` and merges them into the rows already read. */
function readChangedLocalStatuses(
  agentsKey: string,
  changed: readonly string[],
  setStatuses: SetStatuses
): void {
  const asked = (agentsKey ? agentsKey.split(',') : []).filter((agent) => changed.includes(agent))
  if (asked.length === 0) {
    return
  }
  void window.api.agentHookConsent.statuses(asked).then(
    (fresh) =>
      setStatuses((current) =>
        current === null
          ? current
          : [...current.filter((status) => !asked.includes(status.agent)), ...fresh]
      ),
    () => {}
  )
}

/** This computer: its own CLIs (WSL distros included) and agent configs, through main's consent service. */
export function useLocalAgentHookRows(): AgentHookRowsSource {
  // Select the stored record (a stable reference); the merged list is derived from it.
  const detectedByContext = useAppStore((state) => state.localDetectedAgentIdsByContext)
  const inventory = { localDetectedAgentIdsByContext: detectedByContext }
  const detected = readThisComputerDetectedAgents(inventory)
  const runtime = useAppStore((state) => state.settings?.localWindowsRuntimeDefault)
  const consent = useAppStore((state) => state.settings?.agentHookConsent)
  // By value: settings writes republish a fresh copy of unchanged answers.
  const consentKey = JSON.stringify(consent ?? {})
  const ensureNativeDetectedAgents = useAppStore((state) => state.ensureNativeDetectedAgents)
  const [statuses, setStatuses] = useState<AgentHookInstallStatus[] | null>(null)
  const agents = detected?.filter(isAgentHookTarget) ?? null
  // Only detected agents' configs are read (each read parses a config file).
  const agentsKey = (agents ?? []).join(',')
  const refresh = (): void => readLocalStatuses(agentsKey, setStatuses)
  useEffect(() => {
    void ensureNativeDetectedAgents()
  }, [ensureNativeDetectedAgents])
  useEffect(() => readLocalStatuses(agentsKey, setStatuses), [agentsKey])
  // An answer here, on the card or from another client re-reads only the agents it changed.
  const lastConsentKey = useRef(consentKey)
  useEffect(() => {
    const previous = lastConsentKey.current
    lastConsentKey.current = consentKey
    // A decision in flight re-reads its own agents when it finishes.
    if (previous !== consentKey && !isAgentHookDecisionInFlight()) {
      readChangedLocalStatuses(agentsKey, changedConsentAgents(previous, consentKey), setStatuses)
    }
  }, [consentKey, agentsKey])
  useEffect(
    () =>
      onAgentHookStatusesChanged((changed) =>
        readChangedLocalStatuses(agentsKey, changed, setStatuses)
      ),
    [agentsKey]
  )
  return {
    agents,
    onDisk: readHostDetectedAgents(inventory),
    isWslRemovalUnavailable: (agent) => isWslHookRemovalUnavailable(inventory, agent, runtime),
    consent,
    statuses,
    refresh,
    decide: decideOnThisComputer
  }
}
