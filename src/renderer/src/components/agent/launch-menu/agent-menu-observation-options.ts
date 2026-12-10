import type { AgentObservationGroup } from '@/lib/agent-session/launch/inventory/useDetectedAgents'

export type AgentMenuObservationOptions = {
  projectNewTabDefault?: boolean
  offerAgentSetup?: boolean
  /** The picker offers a terminal, the act that starts a stopped WSL distro. */
  terminalOffered?: boolean
  /** The tab group whose launch surface this is; its observed hosts survive a layout remount. */
  observationGroup?: AgentObservationGroup
}
