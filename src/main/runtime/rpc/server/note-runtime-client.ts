import type { RuntimeCapability } from '../../../../shared/remote-runtime/protocol/protocol-version'
import type { OrcaRuntimeService } from '../../orca-runtime'

/** A paired desktop connected: the sidebar's unread raising and bot chats' countdowns learn what it can
 *  do. An older desktop never holds a bot chat open, so none counts down until it leaves. */
export function noteRuntimeClient(
  runtime: OrcaRuntimeService,
  connectionId: string,
  capabilities: readonly RuntimeCapability[]
): void {
  runtime.sidebarFacts?.noteRuntimeClient(connectionId, capabilities)
  const autoClose = runtime.botChatAutoClose
  if (autoClose) {
    autoClose.clientConnected(connectionId, capabilities)
    runtime.registerSubscriptionCleanup(
      `bot-chat-auto-close-client-${connectionId}`,
      () => autoClose.clientDisconnected(connectionId),
      connectionId
    )
  }
}
