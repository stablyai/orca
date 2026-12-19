import type { StructuredSessionSurface } from '../../agent-session/lifecycle/structured-agent-session-close'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

export type StructuredSessionTabPublicationInput = {
  workspaceId: string
  sessionId: string
  agent: StructuredAgentId
  activate: boolean
  navigation?: 'caller'
  capture?: (surface: StructuredSessionSurface) => void
  workspaceAuthority?: {
    writerFence?: Int32Array
    check(): void
    current(): boolean
    committed(): void
    saving(work: Promise<void>): void
  }
  notify?: boolean
  /** The host tab id a create reserved; a session that already has a tab keeps its own. */
  tabId?: string
  /** This machine's window made the create; its own open places the tab. */
  placedByWindow?: boolean
  /** Where the creating paired client opens the chat. */
  placement?: { groupId?: string; afterTabId?: string }
}
