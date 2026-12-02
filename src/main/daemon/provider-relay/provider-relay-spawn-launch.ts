import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { ProviderRelaySpawnSpec } from '../protocol/daemon-provider-relay-protocol'
import { ProviderRelay } from './provider-relay'
import type { ProviderRelayDirectory } from './provider-relay-directory'
import { readProviderRelayDetachPolicy } from './provider-relay-idle-stop'

const MAX_CHAT_KEY_CHARS = 1024

export type SpawnedRelayHandle = {
  relayId: string
  relay: ProviderRelay
  managed: ReturnType<ProviderRelayDirectory['spawn']>
  failure: { error: (Error & { code?: unknown }) | null }
}

/** Spawns the managed provider process and constructs its configured `ProviderRelay`. */
export function startProviderRelayInstance(input: {
  prepared: ProviderRelayDirectory
  platform: NodeJS.Platform
  spec: ProviderRelaySpawnSpec
  chatKey: string
  agent: unknown
  policy: unknown
  keep: unknown
  log: (event: string, details?: Record<string, unknown>) => void
  onSettled: (relay: ProviderRelay) => void
  onDetached: (relay: ProviderRelay) => void
  onIdleUnread: (relay: ProviderRelay) => void
}): SpawnedRelayHandle {
  const { prepared, platform, spec, chatKey, agent, policy, keep, log } = input
  const relayId = `r-${process.pid}-${randomUUID()}`
  const managed = prepared.spawn(
    { command: spec.command, args: spec.args, cwd: spec.cwd, env: spec.env },
    {
      site: 'daemon-provider-relay',
      allowHost: false,
      platform,
      inheritedEnv: {},
      ownerExecutable: spec.ownerExecutable
    }
  )
  const failure: { error: (Error & { code?: unknown }) | null } = { error: null }
  managed.child.on('error', (error: Error & { code?: unknown }) => void (failure.error ??= error))
  const relay = new ProviderRelay({
    relayId,
    chatKey,
    agent: typeof agent === 'string' && agent.length <= MAX_CHAT_KEY_CHARS ? agent : null,
    managed,
    // A command the agent moved to its own process group must not outlive a close.
    tree: prepared.reaper(managed.child, {
      site: 'daemon-provider-relay-close',
      exited: () => managed.rootVerdict === 'exited',
      supervised: managed.supervised
    }),
    spoolPath: join(prepared.directory, `${relayId}.ndjson`),
    log,
    onSettled: () => input.onSettled(relay),
    onDetached: () => input.onDetached(relay),
    onIdleUnread: () => input.onIdleUnread(relay)
  })
  relay.idleStopPolicy.configure(readProviderRelayDetachPolicy(policy))
  relay.pending.kept.configure(keep)
  return { relayId, relay, managed, failure }
}
