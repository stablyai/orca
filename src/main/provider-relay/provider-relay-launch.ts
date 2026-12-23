import type { DaemonEndpointIdentity } from '../daemon/protocol/daemon-hello-protocol'
import type {
  ProviderRelayKeepSpec,
  ProviderRelaySpawnSpec
} from '../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ManagedProviderProcess } from '../provider-process/managed-provider-process'
import type { ProviderRelayWorkMarkers } from './provider-relay-agent-markers'
import type { KeptProviderRelay } from './provider-relay-launch-inventory'
import type { RelayedProviderChild } from './relayed-provider-child'

export type RelayedProviderProcess = {
  managed: ManagedProviderProcess
  child: RelayedProviderChild
  /** True when this chat's agent kept running from before this app started. */
  reattached: boolean
  /** Reattach only: gives the agent back to the daemon, unread output kept, for a later open. */
  keep?: () => Promise<void>
}

/** How a chat asks the daemon for its agent: a reattach of the kept one, or a new start. */
export type ProviderRelayLaunch = {
  chatKey: string
  markers: ProviderRelayWorkMarkers
  /** Reattach only: lines this lets through while the rest wait for `releaseOutput()`. */
  passWhileHeld?: (line: string) => boolean
  /** The agent's whole environment, when its caller already scrubbed it (not merged over the app's). */
  inheritedEnv?: Record<string, string>
  /** `spawn`: a still-listed kept agent refuses the start (its reattach is the caller's own). */
  only?: 'spawn' | 'reattach'
  /** The chat runs one agent at a time: its daemon refuses a start beside one still running. */
  exclusive?: true
  /** Session state the daemon keeps for the next attach; only a daemon that can keep it relays. */
  keep?: ProviderRelayKeepSpec
  /** Right before the daemon spawns a fresh agent; null falls back cleanly, throw refuses. */
  beforeSpawn?: (
    spec: ProviderRelaySpawnSpec,
    daemon: DaemonEndpointIdentity,
    client: DaemonClient
  ) => Promise<ProviderRelaySpawnSpec | null>
  /** Runs synchronously immediately before `channel.spawn` writes the request. */
  assertBeforeSpawn?: () => void
  /** Records the exact child before first attach, including one found after a lost spawn reply. */
  recordSpawn?: (relayId: string, pid: number) => Promise<void>
  /** An agent serving several chats: acks wait on all of theirs, not on one chat's journal. */
  durable?: (force: boolean) => Promise<boolean>
  /** Its chats work in folders other than its own cwd, so a folder probe can't vouch for them. */
  servesManyFolders?: boolean
  /** A shared agent kept from the last run: attached as is, with no chat's run gate (its chats own theirs). */
  attach?: KeptProviderRelay
}
