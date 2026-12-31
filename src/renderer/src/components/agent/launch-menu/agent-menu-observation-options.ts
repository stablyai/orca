import type { AgentObservationGroup } from '@/lib/agent-session/launch/inventory/useDetectedAgents'

export type AgentMenuObservationOptions = {
  offerAgentSetup?: boolean
  /** Even when the default surface is terminal, include installed chat-only agents (no CLI) and say
   *  which CLIs are too old to chat. */
  includeChatOnlyInstalled?: boolean
  /** The picker offers a terminal, the act that starts a stopped WSL distro. */
  terminalOffered?: boolean
  /** The tab group whose launch surface this is; its observed hosts survive a layout remount. */
  observationGroup?: AgentObservationGroup
  /** Set false for non-picker observers (e.g. ChecksPanel) that stay mounted across worktree switches. */
  revalidateStaleInventory?: boolean
  /** Use the target host's Chat/CLI defaults for a menu that opens an agent tab there. */
  useHostSurfaceDefaults?: boolean
}
