// Where a Codex launch finds the bridge. Empty unless the desktop app installed one.
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { BotToolServer } from '../../../shared/bot-tools'

export type CodexOrchestrationBridge = {
  /** Whether this chat may get the bridge at all; mints nothing. */
  offers(record: AgentSessionRecord, workspacePath: string): Promise<boolean>
  serverFor(record: AgentSessionRecord, workspacePath: string): Promise<BotToolServer>
  /** Whether any chat holds the bridge right now. */
  isServing(): boolean
  revokeSession(sessionId: string, throughFence?: number): void
}

let installed: CodexOrchestrationBridge | null = null

export function setCodexOrchestrationBridge(bridge: CodexOrchestrationBridge | null): void {
  installed = bridge
}

export const codexOrchestrationBridge = (): CodexOrchestrationBridge | null => installed
