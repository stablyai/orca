import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import type { ProviderProcessTree } from '../../provider-process/provider-process-close'

/** What the host gives one daemon-owned agent's relay. */
export type ProviderRelayOptions = {
  relayId: string
  chatKey: string
  agent?: string | null
  managed: ManagedProviderProcess
  /** Reaps the agent's descendants on close, as the app does for an agent it runs itself. */
  tree?: ProviderProcessTree
  spoolPath: string
  /** Test seam; defaults to the reader's own spill size. */
  lineSpillBytes?: number
  log?: (event: string, details?: Record<string, unknown>) => void
  /** The agent exited or its stdout ended: the record may now be finished or expire. */
  onSettled: () => void
  /** No client is attached anymore; an ended relay may now expire. */
  onDetached: () => void
  /** Detached and idle but for output no app took. */
  onIdleUnread?: () => void
}

export type RelayHostOptions = {
  /** `<daemon runtime dir>`; spools and the ownership journal live under its `chat-relay/`. */
  runtimeDir: string
  appVersion: string | null
  entryPath: string | null
  /** Echoed in spawn and list replies so a client knows which daemon start holds an agent. */
  daemonInstance?: string | null
  /** Holds a tool relay front (only where the relay protocol is advertised). */
  toolRelayFront?: boolean
  /** Accepts attachment-scoped flow control (`relayCredit`, `attachmentId`). */
  flowControl?: boolean
  platform?: NodeJS.Platform
  acceptsWork: () => boolean
  onLiveCountChanged: () => void
  log: (event: string, details?: Record<string, unknown>) => void
}
