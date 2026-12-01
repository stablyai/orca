import type { ProviderRelayKeepSpec } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { ProviderRelayWorkMarkers } from './provider-relay-agent-markers'
import type { KeptProviderRelay } from './provider-relay-launch-inventory'

/** How a chat asks the daemon for its agent: a reattach of the kept one, or a new start. */
export type ProviderRelayLaunch = {
  chatKey: string
  markers: ProviderRelayWorkMarkers
  /** Reattach only: lines this lets through while the rest wait for `releaseOutput()`. */
  passWhileHeld?: (line: string, seq: number | null) => boolean
  /** The agent's whole environment, when its caller already scrubbed it (not merged over the app's). */
  inheritedEnv?: Record<string, string>
  /** `spawn`: a still-listed kept agent refuses the start (its reattach is the caller's own). */
  only?: 'spawn' | 'reattach'
  /** Session state the daemon keeps for the next attach; only a daemon that can keep it relays. */
  keep?: ProviderRelayKeepSpec
  /** A spawn left unanswered, or started but never attached, fails the launch rather than leave
   *  the caller to start a second agent beside one the daemon may still run (on the same files). */
  uncertainSpawnFails?: true
  /** The agent's reader drops longer lines, so the app never joins one whole. */
  maxLineChars?: number
  /** Right before the daemon spawns a fresh agent (none kept to reattach); a throw refuses it. */
  beforeSpawn?: () => Promise<void>
  /** An agent serving several chats: acks wait on all of theirs, not on one chat's journal. */
  durable?: (force: boolean) => Promise<boolean>
  /** Its chats work in folders other than its own cwd, so a folder probe can't vouch for them. */
  servesManyFolders?: boolean
  /** A shared agent kept from the last run: attached as is, with no chat's run gate (its chats own theirs). */
  attach?: KeptProviderRelay
}
