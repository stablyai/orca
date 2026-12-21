import type { AgentObservationGroup } from '@/lib/agent-session/launch/inventory/useDetectedAgents'

export type AgentMenuObservationOptions = {
  projectNewTabDefault?: boolean
  offerAgentSetup?: boolean
  /** Include installed chat-only agents (no CLI) even when the default surface is terminal. */
  includeChatOnlyInstalled?: boolean
  /** The picker offers a terminal, the act that starts a stopped WSL distro. */
  terminalOffered?: boolean
  /** The tab group whose launch surface this is; its observed hosts survive a layout remount. */
  observationGroup?: AgentObservationGroup
  /** Set false for non-picker observers (e.g. ChecksPanel) that stay mounted across worktree switches. */
  revalidateStaleInventory?: boolean
}
