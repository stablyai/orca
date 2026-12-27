import { edgeHostSlot } from '@orca-cloud/push-contract/edge-host-slot'
import type { Env } from './env'
import type { PushShard } from './push-shard'

// Near the gateway, and near Apple and Google.
export const SHARD_LOCATION = 'enam'

export function shardCount(env: Env): number {
  const count = Number(env.SHARD_COUNT)
  if (!Number.isInteger(count) || count < 1 || count > 1024) {
    throw new Error('SHARD_COUNT must be 1 to 1024')
  }
  return count
}

export function shardAt(env: Env, index: number): DurableObjectStub<PushShard> {
  // The count is in the name, so a changed count can never mix two layouts in one object.
  const id = env.SHARD.idFromName(`${shardCount(env)}-${index}`)
  return env.SHARD.get(id, { locationHint: SHARD_LOCATION })
}

export function shardForSlot(env: Env, slot: number): DurableObjectStub<PushShard> {
  return shardAt(env, slot % shardCount(env))
}

export function shardForHost(env: Env, hostFingerprint: string): DurableObjectStub<PushShard> {
  return shardForSlot(env, edgeHostSlot(hostFingerprint))
}

// How long a host's shard has only failed, as this Worker instance sees it.
const SHARD_DOWN_MS = 15_000
const failingSince = new Map<number, number>()

export function shardAnswered(env: Env, hostFingerprint: string): void {
  failingSince.delete(edgeHostSlot(hostFingerprint) % shardCount(env))
}

// True once the shard has failed for longer than a restart takes.
export function shardFailed(env: Env, hostFingerprint: string, now = Date.now()): boolean {
  const index = edgeHostSlot(hostFingerprint) % shardCount(env)
  const since = failingSince.get(index) ?? now
  failingSince.set(index, since)
  return now - since > SHARD_DOWN_MS
}
