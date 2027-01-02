import { useSyncExternalStore } from 'react'
import {
  customAgentLabelsVersion,
  subscribeCustomAgentLabels
} from '#shared/agent-status/presentation/custom-agent-label-registry'
import { mobileTuiAgentLabel } from './mobile-tui-agents'

/** The agent's name on screen; a custom agent's appears once its computer has told it. */
export function useMobileTuiAgentLabel(agent: string): string
export function useMobileTuiAgentLabel(agent: string | null | undefined): string | undefined
export function useMobileTuiAgentLabel(agent: string | null | undefined): string | undefined {
  return useSyncExternalStore(subscribeCustomAgentLabels, () =>
    agent ? mobileTuiAgentLabel(agent) : undefined
  )
}

let current = { version: -1, label: mobileTuiAgentLabel }

// A new function per set of names, so a memo that words an agent runs again.
function currentLabel(): (agent: string) => string {
  const version = customAgentLabelsVersion()
  if (version !== current.version) {
    current = { version, label: (agent) => mobileTuiAgentLabel(agent) }
  }
  return current.label
}

/** Words any agent; renders again when a custom agent's name arrives or changes. */
export function useMobileTuiAgentLabels(): (agent: string) => string {
  return useSyncExternalStore(subscribeCustomAgentLabels, currentLabel)
}
