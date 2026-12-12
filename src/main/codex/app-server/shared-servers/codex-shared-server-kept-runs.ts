export {
  pooledRelayRunFromRecord as codexPooledRunFromRecord,
  pooledRelayRunGate as codexPooledRunGate,
  pooledRelayRunOf as codexPooledRunOf,
  type PooledRelayRun as CodexPooledRun,
  type PooledRelayServerPlacement as CodexPooledServerPlacement
} from '../../../provider-relay/provider-relay-pooled-runs'

/** The launch key a shared server's relay was named with (`codex-pool:<key>:<id>`). */
export function codexSharedRelayServerKey(chatKey: string): string | null {
  const [prefix, key] = chatKey.split(':')
  return prefix === 'codex-pool' && key ? key : null
}

/** Stable launch proof excludes the fresh-server nonce used when the CLI version is unknown. */
export function codexSharedRelayRetainedLaunchKey(chatKey: string): string | undefined {
  const [prefix, , , key] = chatKey.split(':')
  return prefix === 'codex-pool' && key && /^[a-f0-9]{64}$/.test(key) ? key : undefined
}
