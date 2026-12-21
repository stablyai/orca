// The runtime layer that tells phones what a desktop relays changed, so they re-read instead of polling.
import { OrcaRuntimeWithAgentQuestions } from './orca-runtime-agent-questions'
import type { RuntimeStore } from './runtime-store-contract'
import type { TerminalOpenedDocument } from '../terminal/open-relay/terminal-opened-documents'

export abstract class OrcaRuntimeWithRelayHostNotices extends OrcaRuntimeWithAgentQuestions {
  /** Non-throwing store read for fallback RPC paths that must degrade to null when store-less. */
  peekStore(): RuntimeStore | null {
    return this.store
  }

  /** What mobileRelay.hosts.list answers changed. */
  notifyRelayHostsChanged(): void {
    this.emitClientEvent({ type: 'relayHostsChanged' })
  }

  /** A relayed server's agent rows changed. */
  notifyRelayHostRowsChanged(hostId: `runtime:${string}`): void {
    this.emitClientEvent({ type: 'relayHostRowsChanged', hostId })
  }

  /** A local terminal ran `open` on a worktree file a phone can preview. */
  notifyTerminalDocumentOpened(document: TerminalOpenedDocument & { worktreeId: string }): void {
    this.emitClientEvent({ type: 'terminalDocumentOpened', ...document })
  }
}
