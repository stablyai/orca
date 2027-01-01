import { useSyncExternalStore } from 'react'
import { subscribeCustomAgentLabels } from '#shared/agent-status/presentation/custom-agent-label-registry'
import { mobileTuiAgentLabel } from './mobile-tui-agents'

/** The agent's name on screen; a custom agent's appears once its computer has told it. */
export function useMobileTuiAgentLabel(agent: string): string
export function useMobileTuiAgentLabel(agent: string | null | undefined): string | undefined
export function useMobileTuiAgentLabel(agent: string | null | undefined): string | undefined {
  return useSyncExternalStore(subscribeCustomAgentLabels, () =>
    agent ? mobileTuiAgentLabel(agent) : undefined
  )
}
