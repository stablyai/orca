import { edgeHostSlot } from '@orca-cloud/push-contract/edge-host-slot'
import type { Env } from './env'
import type { AlertShard } from './push-shard'

// Near the gateway, and near Apple and Google.
export const SHARD_LOCATION = 'enam'

export function shardCount(env: Env): number {
  const count = Number(env.SHARD_COUNT)
  if (!Number.isInteger(count) || count < 1 || count > 1024) {
    throw new Error('SHARD_COUNT must be 1 to 1024')
  }
  return count
}

export function shardAt(env: Env, index: number): DurableObjectStub<AlertShard> {
  // The count is in the name, so a changed count can never mix two layouts in one object.
  const id = env.SHARD.idFromName(`${shardCount(env)}-${index}`)
  return env.SHARD.get(id, { locationHint: SHARD_LOCATION })
}

export function shardForSlot(env: Env, slot: number): DurableObjectStub<AlertShard> {
  return shardAt(env, slot % shardCount(env))
}

export function shardForHost(env: Env, hostFingerprint: string): DurableObjectStub<AlertShard> {
  return shardForSlot(env, edgeHostSlot(hostFingerprint))
}
