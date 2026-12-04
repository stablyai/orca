import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import type { ProviderProcessTree } from '../../provider-process/provider-process-close'
import type { ProviderRelayRecord } from '../protocol/daemon-provider-relay-protocol'

/** Options for one relay's seq-numbered stdout spool. */
export type ProviderRelaySpoolOptions = {
  path: string
  /** Called with each record while a client is attached, in seq order. */
  deliver: (record: ProviderRelayRecord) => void
  /** True asks the owner to stop reading the agent's stdout; the agent is never ended for size. */
  onPressureChanged: (paused: boolean) => void
  /** Resolves once the client's stream can take more, so a replay never floods its socket. */
  drained?: () => Promise<void>
  /** The detached file could not be read back; its records are gone and the owner ends the agent. */
  onFileLost?: () => void
  /** Unacked output reached half the memory cap: a client acking in batches should ack now. */
  onAckWanted?: (throughSeq: number) => void
  /** A still-paused spool made progress on an ack and can ask again. */
  onPausedAckProgress?: () => void
  /** A release left nothing held, which can happen without an ack (a kept span let go at the cap). */
  onDrained?: () => void
  memoryCapBytes?: number
  fileCapBytes?: number
}

/** What the host gives one daemon-owned agent's relay. */
export type ProviderRelayOptions = {
  relayId: string
  chatKey: string
  agent?: string | null
  managed: ManagedProviderProcess
  requireTreeProof?: boolean
  /** Reaps the agent's descendants on close, as the app does for an agent it runs itself. */
  tree?: ProviderProcessTree
  spoolPath: string
  /** Test seam; defaults to the reader's own spill size. */
  lineSpillBytes?: number
  /** Test seam; defaults to RELAY_POST_EXIT_FLUSH_MS. */
  postExitFlushMs?: number
  log?: (event: string, details?: Record<string, unknown>) => void
  /** The agent exited or its stdout ended: the record may now be finished or expire. */
  onSettled: () => void
  /** No client is attached anymore; an ended relay may now expire. */
  onDetached: () => void
  /** Detached and idle but for output no app took. */
  onIdleUnread?: () => void
}
